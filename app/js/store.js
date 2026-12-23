// The page's state: the last snapshot of the household, with the commands not yet saved replayed on top.
//
// A source gives the store its data:
//   load()                  a promise of a snapshot
//   send(command, patch)    a promise of the snapshot after {id, type, for, args}; patch is for a source with no server
//   listen(revision, online) calls revision(n, epoch) on a change, revision() when word may have been missed,
//                           and online(bool) as the connection goes and comes
//   upload(file, person)    a promise of the snapshot with the person's new picture
//   keeps, resends          false for a source whose unsent commands must not outlive the page, or wait for a press
// A failed call rejects with an error whose kind is 'refused' (final, with code and maybe snapshot),
// 'expired' (the sign-in ran out), 'failed' (the server's own error) or anything else (not reached).
// The refusal 'other_person' says that somebody else has signed in since the command was made.
import { LEVELS, WEEKDAYS, WEEKDAYS_SHORT, nutrients, standingOf } from './data.js';

// The address hash carries a route and a state flag, in any of three forms:
//   #day/2                 route only
//   #offline               state flag only (the bare name)
//   #day/2?state=offline   route plus state flag (also #state=offline, #day/2&state=offline)
// A flag changes only what the development preview makes up.
export const FLAGS = ['loading', 'empty', 'offline', 'unsaved', 'error', 'replacing', 'noshopping', 'far', 'notarget', 'emptyday', 'halfplanned', 'nosupplements', 'ready'];

export function parseHash(hash = '') {
  let raw = hash.replace(/^#/, '');
  try { raw = decodeURIComponent(raw); } catch { /* a malformed escape stays as typed */ }
  const parts = raw.split(/[?&]/);
  let route = '';
  let flag = 'ready';
  for (const part of parts) {
    if (part.startsWith('state=')) flag = part.slice(6);
    else if (FLAGS.includes(part) && !route) flag = part;
    else if (!route) route = part;
  }
  return { route, flag: FLAGS.includes(flag) ? flag : 'ready' };
}

const SLOTS = ['breakfast', 'main', 'other'];
// The main meal is in the evening on weekdays and at midday on weekends.
const BY_TIME = { weekday: ['breakfast', 'other', 'main'], weekend: ['breakfast', 'main', 'other'] };
const OFFLINE_OK = ['tick', 'count', 'shop.tick', 'shop.untick', 'kitchen.step'];
const HOLD_MS = 2000;
// How long after a press lets go to wait for its click.
const CLICK_MS = 350;
const FIRST_WAIT_MS = 1000;
const LONGEST_WAIT_MS = 60000;
// The server forgets a command's id after 30 days; sent later than that it would be applied again.
const KEPT_MS = 29 * 864e5;
// A tick or a counted step means little once the shop or the kitchen has moved on.
const SHOP_KEPT_MS = 864e5;
// A command the server itself fails on this often would hold up all behind it for good.
const SERVER_ERRORS = 5;
// The page's own code for a command it stopped sending, apart from every refusal of the server's.
const GIVEN_UP = 'given-up';
// Body details are private and the device may be shared.
const NEVER_KEPT = ['me.body', 'me.targets'];

const EMPTY = {
  epoch: '', revision: 0, today: '', daysFrom: '', daysTo: '', days: [],
  me: { id: '', name: '', email: '', timeZone: '', role: 'member', settings: { appearance: 'system', weekStart: 'monday' }, body: null, overrides: { kcal: null, protein: null, fibre: null } },
  people: [], dishes: [], taste: [], supplements: [], lists: [], shop: [], kitchen: [],
};

const state = {};
const listeners = new Set();
const noticeListeners = new Set();
const goals = {}; // one object for as long as the page is open, refreshed in place

let source = null;
let stopListening = null;
let generation = 0; // the listening of an earlier start is ignored
let turn = 0; // answers asked for before a fresh start, or before the person changed, are not theirs
let server = null; // the last snapshot applied
let incoming = null; // a newer snapshot waiting for the hold to end
let incomingByOthers = false;
let queue = []; // commands: {id, type, args, label, key, kind, patch, failed, done}
let sending = null;
let fetching = null;
let fetchAgain = false;
let loadFailed = false;
let loadWorks = false; // whether the last load got an answer
// A server that reads but cannot write would otherwise cost every waiting change, one after another.
let gaveUpOnErrors = false; // and nothing has been saved since
let owner = ''; // the person whose unsent commands are in the browser's storage
let sequence = 0; // keeps apart commands made in the same millisecond
const renamed = new Map(); // the made-up key of an added row → the key the server gave it
const pastEpochs = new Set();
let holds = 0;
let holdTimer = 0;
let owed = false; // a redraw waiting for the hold to end
let listening = false;
let leaving = false; // another person signed in and a reload is on its way: this page acts for nobody

export const getState = () => state;
export function subscribe(fn) {
  listeners.add(fn);
  return () => listeners.delete(fn);
}
export function emit() {
  for (const fn of [...listeners]) fn(state);
}
// fn({kind, message}), kind being 'refused' (with its code), 'expired', 'offline' or 'unsaved': something to
// tell the person.
export function onNotice(fn) {
  noticeListeners.add(fn);
  return () => noticeListeners.delete(fn);
}
const notice = (n) => { for (const fn of [...noticeListeners]) fn(n); };
const EXPIRED = { kind: 'expired', message: 'Reload the page to sign in again' };

// Calls `again` after a wait that doubles from a second to a minute until reset.
function backoff(again) {
  let timer = 0;
  let wait = FIRST_WAIT_MS;
  return {
    schedule() {
      if (timer) return;
      timer = setTimeout(() => { timer = 0; again(); }, wait);
      wait = Math.min(wait * 2, LONGEST_WAIT_MS);
    },
    reset() {
      clearTimeout(timer);
      timer = 0;
      wait = FIRST_WAIT_MS;
    },
  };
}
const loadAgain = backoff(() => refresh());
const sendAgain = backoff(() => resend());

// Sends what is waiting without a press.
function resend() {
  if (state.online && !state.expired && queue.some((c) => c.failed && !c.done)) retry();
}

// Starts again from this source; the promise settles when the first load has, well or not.
export function start(from) {
  generation++;
  turn++;
  stopListening?.();
  source = from;
  server = null;
  incoming = null;
  incomingByOthers = false;
  queue = [];
  sending = null;
  fetching = null;
  fetchAgain = false;
  loadFailed = false;
  loadWorks = false;
  gaveUpOnErrors = false;
  owner = '';
  renamed.clear();
  pastEpochs.clear();
  loadAgain.reset();
  sendAgain.reset();
  holds = 0;
  clearTimeout(holdTimer);
  holdTimer = 0;
  owed = false;
  leaving = false;
  const { route, flag } = parseHash(globalThis.location?.hash);
  Object.assign(state, { route, flag, online: true, expired: false, changedMeals: [], undo: null });
  listenToWindow();
  recompute();
  emit();
  const mine = generation;
  stopListening = source.listen(
    (revision, epoch) => {
      const latest = incoming ?? server;
      if (mine === generation && (revision === undefined || (latest && (epoch !== latest.epoch || revision > latest.revision)))) refresh();
    },
    (online) => { if (mine === generation) connection(online); },
  );
  return refresh();
}

function connection(online) {
  // A server that is down says so at every attempt to reopen the stream.
  if (state.online === online) return;
  state.online = online;
  emitWhenStill();
  if (online) {
    refresh();
    sendAgain.reset();
    resend();
  } else {
    // A load still tells a lost connection from a sign-in that ran out.
    loadAgain.schedule();
  }
}

// ---- snapshots

export function refresh() {
  if (fetching) {
    fetchAgain = true;
    return fetching;
  }
  const mine = generation;
  const from = source;
  fetching = (async () => {
    let failed;
    do {
      fetchAgain = false;
      failed = false;
      const asked = turn;
      try {
        const snapshot = await from.load();
        if (mine !== generation) return;
        loadFailed = false;
        loadWorks = true;
        loadAgain.reset();
        // Asked before the person changed, it may still be the earlier one's.
        if (asked !== turn) fetchAgain = true;
        else receive(snapshot, true);
      } catch (err) {
        if (mine !== generation) return;
        failed = true;
        loadWorks = false;
        if (err.kind === 'expired') expire();
        if (!server) {
          loadFailed = true;
          if (recompute()) emit();
        }
      }
    } while (fetchAgain);
    fetching = null;
    if (failed && !state.expired) loadAgain.schedule();
  })();
  return fetching;
}

function expire() {
  if (state.expired) return;
  state.expired = true;
  loadAgain.reset();
  sendAgain.reset();
  // Only a reload signs in again, so nothing is left to listen for.
  stopListening?.();
  stopListening = null;
  notice(EXPIRED);
  emit();
}

function receive(snapshot, byOthers) {
  if (leaving) return;
  const latest = incoming ?? server;
  // Another person's snapshot is always taken, and at once.
  const other = !!latest && !!snapshot && snapshot.me.id !== latest.me.id;
  // The server starts a new epoch, with revisions of its own, each time it starts.
  const fresh = snapshot && (other || (!pastEpochs.has(snapshot.epoch)
    && (!latest || snapshot.epoch !== latest.epoch || snapshot.revision > latest.revision)));
  if (fresh) {
    if (latest && snapshot.epoch !== latest.epoch) pastEpochs.add(latest.epoch);
    incoming = snapshot;
    incomingByOthers = byOthers;
  }
  if (!holds || other) flush();
  else flushLater();
}

const flushLater = () => { holdTimer ||= setTimeout(() => { holds = 0; flush(); }, HOLD_MS); };

// For news that draws or takes away a line above the lists: drawn during a press, it would move the
// button from under the finger, and the press would be lost.
function emitWhenStill() {
  if (!holds) return emit();
  owed = true;
  flushLater();
}

// A confirmed command leaves the queue only together with a snapshot that holds its change.
function flush() {
  clearTimeout(holdTimer);
  holdTimer = 0;
  const before = state.snapshot.days;
  let mark = incomingByOthers && server?.days;
  if (incoming) server = incoming;
  incoming = null;
  queue = queue.filter((c) => !c.done);
  const changedPerson = !!owner && !!server?.me?.id && server.me.id !== owner;
  if (changedPerson) {
    leaving = !!globalThis.location?.reload;
    forgetPerson();
    mark = false;
  }
  const adopted = !leaving && server?.me?.id && server.me.id !== owner;
  if (adopted) adopt(server.me.id);
  let changed = recompute();
  if (mark) changed = markChanged(before) || changed;
  // The screens hold drafts and notices of their own, which only a fresh page is sure to lose. It
  // is asked for without drawing first: a screen that threw would stop it for good.
  if (leaving) return globalThis.location.reload();
  if (changed || changedPerson || owed) {
    owed = false;
    emit();
  }
  if (adopted && !state.expired) pump();
}

// Nothing of the person before stays. What the browser keeps for them waits for their next load here;
// what it never keeps is dropped.
function forgetPerson() {
  turn++;
  for (const command of queue) command.tell(false);
  queue = [];
  sending = null;
  owner = '';
  renamed.clear();
  sendAgain.reset();
  goals.value = null;
  state.undo = null;
  state.changedMeals = [];
}

// A page or sheet that is moving holds updates back, so that they do not stutter it.
export function hold() { holds++; }
export function release() {
  if (holds && --holds === 0 && holdTimer) flush();
}

function listenToWindow() {
  const target = globalThis.window;
  if (listening || !target) return;
  listening = true;
  const pressed = new Set();
  let waiting = [];
  const letGo = () => {
    for (const timer of waiting) clearTimeout(timer);
    for (const _ of waiting.splice(0)) release();
  };
  target.addEventListener('pointerdown', (e) => {
    if (!pressed.has(e.pointerId)) hold();
    pressed.add(e.pointerId);
  }, true);
  target.addEventListener('pointerup', (e) => { if (pressed.delete(e.pointerId)) waiting.push(setTimeout(letGo, CLICK_MS)); }, true);
  target.addEventListener('pointercancel', (e) => { if (pressed.delete(e.pointerId)) release(); }, true);
  // In a task of its own, so that everything listening for the click has had it.
  target.addEventListener('click', () => { if (waiting.length) setTimeout(letGo, 0); }, true);
  target.addEventListener('beforeunload', (e) => {
    if (!queue.some((c) => c.unkept && !c.done)) return;
    e.preventDefault();
    e.returnValue = '';
  });
  globalThis.document?.addEventListener('visibilitychange', () => {
    if (globalThis.document.visibilityState !== 'visible' || !source || state.expired) return;
    refresh();
    resend();
  });
  // A move between pages changes no data, so it redraws nothing.
  target.addEventListener('hashchange', () => Object.assign(state, parseHash(globalThis.location.hash)));
}

function markChanged(before) {
  const filling = new Set(queue.filter((c) => c.type === 'plan.fill').flatMap((c) => c.args.dates));
  const old = new Map(before.map((d) => [d.date, d.meals]));
  const fresh = [];
  for (const day of state.snapshot.days) {
    if (!old.has(day.date) || filling.has(day.date)) continue;
    for (const meal of day.meals) {
      if (!old.get(day.date).some((m) => m.slot === meal.slot && m.dish === meal.dish)) fresh.push(`m-${day.date}-${meal.slot}`);
    }
  }
  if (!fresh.length) return false;
  state.changedMeals = [...state.changedMeals, ...fresh];
  return true;
}

export function clearChanged() {
  state.changedMeals = [];
  emit();
}

// The plan button of a failed first load.
export function reload() {
  loadFailed = false;
  if (recompute()) emit();
  return refresh();
}

// ---- commands

export const nameKey = (name) => name.trim().toLowerCase().replace(/\s+/g, ' ');

// What a command changes, on a snapshot it may write to. It is also run on snapshots that already
// hold the change, so every branch sets a value and none adds to one.
export function applyCommand(s, { type, args, as }) {
  // `was` is for the server to compare with; it is no part of what an update changes.
  const a = type.endsWith('.update') ? (({ was, ...rest }) => rest)(args) : args;
  const find = (list, id) => list.find((x) => x.id === id);
  const row = () => s.shop.find((r) => r.row === a.row);
  const put = (list, item) => { if (!find(list, item.id)) list.push(item); };
  const drop = (list, id) => list.filter((x) => x.id !== id);
  switch (type) {
    case 'meal.put': {
      const day = s.days?.find((d) => d.date === a.date);
      if (!day) break;
      day.meals = day.meals.filter((m) => m.slot !== a.slot);
      if (a.dish) day.meals.push({ slot: a.slot, dish: a.dish });
      day.meals.sort((x, y) => SLOTS.indexOf(x.slot) - SLOTS.indexOf(y.slot));
      break;
    }
    case 'taste.set':
      s.taste = s.taste.filter((t) => t.dish !== a.dish);
      if (a.mark) s.taste.push({ dish: a.dish, mark: a.mark });
      s.taste.sort((x, y) => (x.dish < y.dish ? -1 : 1));
      break;
    case 'shop.tick':
    case 'shop.untick':
      if (row()) row().ticked = type === 'shop.tick';
      break;
    case 'shop.move':
      if (row()) row().list = a.list;
      break;
    case 'shop.remove':
      s.shop = s.shop?.filter((r) => r.row !== a.row || r.needs.length);
      if (row()) row().added = false;
      break;
    case 'shop.add':
      if (s.shop && !s.shop.some((r) => nameKey(r.name) === nameKey(a.name))) {
        s.shop.push({ row: as ?? `new:${a.name}`, name: a.name, amount: a.amount, unit: '', list: a.list, ticked: false, added: true, needs: [] });
      }
      break;
    case 'dish.create':
      put(s.dishes, { oneLine: '', serves: null, cookMin: null, kcal: null, protein: null, fibre: null, fat: null, carb: null, estimated: false, vitamins: {}, ingredients: [], steps: [], suits: [], removed: false, newToYou: false, ...a });
      break;
    case 'dish.update':
      Object.assign(find(s.dishes, a.id) ?? {}, a);
      break;
    case 'dish.remove':
    case 'dish.restore':
      Object.assign(find(s.dishes, a.id) ?? {}, { removed: type === 'dish.remove' });
      break;
    case 'kitchen.create':
    case 'kitchen.update':
    case 'kitchen.step': {
      if (!s.kitchen) break;
      if (type === 'kitchen.create') put(s.kitchen, { need: null, standing: 'not-in-plan', ...a });
      const item = find(s.kitchen, a.id);
      if (!item) break;
      if (type === 'kitchen.update') {
        if (item.kind !== a.kind && a.kind) item.need = null;
        Object.assign(item, a);
      }
      // The server applies the difference once; a snapshot that no longer holds `was` has its own say.
      if (type === 'kitchen.step' && item.amount === a.was) item.amount = a.now;
      item.standing = standingOf(item);
      break;
    }
    case 'kitchen.remove':
      s.kitchen = s.kitchen && drop(s.kitchen, a.id);
      break;
    case 'me.profile':
      Object.assign(s.me, a);
      Object.assign(find(s.people, s.me.id) ?? {}, 'name' in a ? { name: a.name } : {}, 'picture' in a ? { picture: a.picture } : {});
      break;
    case 'me.body':
      s.me.body = { ...a };
      break;
    case 'me.targets':
      s.me.overrides = { ...a };
      break;
    case 'me.settings':
      Object.assign(s.me.settings, a);
      break;
    case 'member.role':
      Object.assign(find(s.people, a.person) ?? {}, { role: a.role });
      if (a.person === s.me.id) s.me.role = a.role;
      break;
    case 'supplement.create':
      put(s.supplements, { ...a });
      break;
    case 'supplement.update':
      Object.assign(find(s.supplements, a.id) ?? {}, a);
      break;
    case 'supplement.remove':
      s.supplements = drop(s.supplements, a.id);
      break;
    default: // plan.fill and the restores: only the server knows what comes back
  }
}

function keyOf(type, a) {
  switch (type) {
    case 'shop.tick': case 'shop.untick': return `tick:${a.row}`;
    case 'shop.add': return `shop:${a.name}`;
    case 'shop.remove': case 'shop.move': return `row:${a.row}`;
    case 'kitchen.step': return `count:${a.id}`;
    case 'taste.set': return `taste:${a.dish}`;
    case 'meal.put': return `meal:${a.date}:${a.slot}`;
    case 'plan.fill': return 'plan';
    case 'me.profile': return 'profile';
    case 'me.body': case 'me.targets': return 'goals';
    case 'me.settings': return 'settings';
    case 'member.role': return `role:${a.person}`;
    default: return `${type.startsWith('kitchen.') ? 'stock' : type.split('.')[0]}:${a.id}`;
  }
}

export const newId = () => Array.from(crypto.getRandomValues(new Uint8Array(16)), (b) => b.toString(16).padStart(2, '0')).join('');

export const isOffline = () => !state.online;
export const canChange = (kind) => !leaving && !state.expired && (state.online || OFFLINE_OK.includes(kind));
// True once a reload for another person is asked for: nothing may stand in its way.
export const isLeaving = () => leaving;
export const isUnsaved = (key) => state.unsaved.some((e) => e.key === key);

// For an action that cannot be done now: says why and returns true. False when it can go ahead.
export function blocked() {
  if (leaving) return true;
  if (state.online && !state.expired) return false;
  notice(state.expired ? EXPIRED : { kind: 'offline', message: 'Needs a connection' });
  return true;
}

// Makes one change: shown at once, sent in the background, in order. `label` names it to the person;
// `patch(snapshot)` adds what the page knows of the outcome and the arguments do not say. The result's
// `saved` settles to true once the change is saved, or false when it was refused or has to be retried.
export function send(type, args, { label = '', patch, offline = false } = {}) {
  if (!canChange(offline ? 'tick' : type)) return { ok: false, blocked: true };
  return enqueue([{ type, args, label, patch }]);
}

// ---- unsent commands, kept in the browser so that they outlive the page

// One key for each command, so that two tabs never rewrite each other's. The keys sort by age.
const prefixOf = (person) => `nutrition.unsent.${person}.`;
const slotFor = ({ id, at }) => `${prefixOf(owner)}${String(at).padStart(15, '0')}.${String(sequence++).padStart(6, '0')}.${id}`;
const isEntry = (c) => typeof c?.id === 'string' && typeof c.type === 'string' && typeof c.args === 'object' && c.args !== null && typeof c.at === 'number';

function kept(person) {
  try {
    const slots = Array.from({ length: localStorage.length }, (_, i) => localStorage.key(i));
    return slots.filter((slot) => slot.startsWith(prefixOf(person))).sort().flatMap((slot) => {
      try {
        const c = JSON.parse(localStorage.getItem(slot));
        return isEntry(c) ? [{ ...c, slot }] : [];
      } catch {
        return [];
      }
    });
  } catch {
    return [];
  }
}

// False when the browser would not.
function write(command) {
  if (!owner || source.keeps === false) return false;
  const { id, type, args, label, at } = command;
  command.slot ??= slotFor(command);
  try {
    localStorage.setItem(command.slot, JSON.stringify({ id, type, args, label, at }));
    return true;
  } catch {
    return false;
  }
}

function keep(command) {
  const written = !NEVER_KEPT.includes(command.type) && write(command);
  command.unkept = !written && source.keeps !== false;
}

function forget({ slot }) {
  if (!slot) return;
  try { localStorage.removeItem(slot); } catch { /* storage that cannot be reached holds nothing to send */ }
}

function entry({ id, type, args, label, patch, at, slot }) {
  const command = { id, type, args, label, patch, at, slot, key: keyOf(type, args), kind: type, failed: false, done: false };
  command.saved = new Promise((resolve) => { command.tell = resolve; });
  return command;
}

// Those of someone who never comes back would otherwise stay on the device for good.
function forgetOld() {
  try {
    const slots = Array.from({ length: localStorage.length }, (_, i) => localStorage.key(i));
    for (const slot of slots) {
      const at = /^nutrition\.unsent\..*\.(\d{15})\.\d{6}\.[^.]*$/.exec(slot)?.[1];
      if (at && Date.now() - Number(at) > KEPT_MS) localStorage.removeItem(slot);
    }
  } catch { /* storage that cannot be reached keeps nothing */ }
}

// The first snapshot says who is signed in, and so whose commands to take up again.
function adopt(person) {
  owner = person;
  const early = queue;
  queue = kept(person).filter((c) => !early.some((e) => e.id === c.id)).map(entry);
  // Only now: this person's own old ones are in the queue, where each is given up with word of it.
  forgetOld();
  early.forEach(keep);
  queue.push(...early);
}

// An added row is shown under a made-up key until the answer names the real one; what was done to it
// meanwhile goes there. With no such row, as after a refusal, there is nothing to do it to.
function settleRow(add, snapshot) {
  const from = `new:${add.args.name}`;
  const named = snapshot?.shop?.filter((r) => nameKey(r.name) === nameKey(add.args.name)) ?? [];
  const to = (named.find((r) => r.added) ?? named[0])?.row;
  if (to) {
    add.as = to;
    renamed.set(from, to);
    for (const c of queue) {
      if (c.args.row !== from) continue;
      c.args.row = to;
      c.key = keyOf(c.type, c.args);
      if (c.slot) write(c);
    }
  } else {
    for (const c of queue.filter((x) => x.args.row === from)) {
      c.refused = true;
      c.tell(false);
      forget(c);
    }
    queue = queue.filter((c) => c.args.row !== from);
  }
}

// ---- sending

// Gives a command up for good, and says so.
function giveUp(command, code) {
  command.refused = true;
  command.tell(false);
  queue = queue.filter((c) => c !== command);
  forget(command);
  if (command.type === 'shop.add') settleRow(command, null);
  notice({ kind: 'refused', code, message: command.label ? `${command.label} was not saved` : 'Not saved' });
}

// The server forgets old ids, so a very old command might be applied twice.
function dropStale() {
  const stale = queue.filter((c) => !c.done && Date.now() - c.at > (/^(shop|kitchen)\./.test(c.type) ? SHOP_KEPT_MS : KEPT_MS));
  for (const command of stale) if (queue.includes(command)) giveUp(command, GIVEN_UP);
  if (stale.length && recompute()) emit();
}

function enqueue(changes) {
  // Behind a command that is waiting to be sent again, or with no connection, a new one is not saved either.
  const stuck = !state.online || queue.some((c) => c.failed);
  const added = changes.map((c) => {
    const args = structuredClone(c.args);
    if (renamed.has(args.row)) args.row = renamed.get(args.row);
    if (c.type === 'shop.add') renamed.delete(`new:${args.name}`);
    const command = entry({ ...c, args, id: newId(), at: Date.now() });
    command.failed = stuck;
    keep(command);
    if (stuck) command.tell(false);
    return command;
  });
  const waiting = queue.some((c) => c.failed);
  queue.push(...added);
  if (recompute()) emit();
  if (!waiting) pump();
  const saved = Promise.all(added.map((c) => c.saved)).then((all) => all.every(Boolean));
  const { id } = added.at(-1);
  return stuck ? { ok: false, queued: true, id, saved } : { ok: true, id, saved };
}

function pump() {
  if (leaving) return Promise.resolve();
  if (sending) return sending;
  dropStale();
  // Telling of one given up may have started the loop. Until a snapshot names the person, what
  // they kept from before is not yet in front of the queue.
  if (sending || !owner) return sending ?? Promise.resolve();
  // A loop with nothing to wait for would finish before `sending` is set, and leave it set for good.
  if (!queue.some((c) => !c.done)) return Promise.resolve();
  const mine = turn;
  const to = source;
  const person = owner;
  sending = (async () => {
    while (mine === turn) {
      dropStale();
      const command = queue.find((c) => !c.done);
      if (!command) break;
      const { id, type, args, patch } = command;
      try {
        const snapshot = await to.send({ id, type, for: person, args }, patch);
        command.done = true;
        command.failed = false;
        command.tell(true);
        gaveUpOnErrors = false;
        forget(command);
        if (mine !== turn) return;
        sendAgain.reset();
        if (type === 'shop.add') settleRow(command, snapshot);
        receive(snapshot, false);
      } catch (err) {
        if (mine !== turn) return;
        if (err.code === 'other_person') {
          // Not a verdict on the command: it stays, unsent, for its owner's next load here.
          if (err.snapshot) receive(err.snapshot, false); else await refresh();
          if (mine !== turn) return;
        } else if (err.kind === 'refused') {
          giveUp(command, err.code);
          if (recompute()) emitWhenStill();
          if (err.snapshot) receive(err.snapshot, false); else refresh();
          continue;
        }
        if (err.kind === 'failed') {
          // Only an error from a server that otherwise answers counts against the command.
          await refresh();
          if (mine !== turn) return;
          if (loadWorks && (command.errors = (command.errors ?? 0) + 1) >= SERVER_ERRORS && !gaveUpOnErrors) {
            gaveUpOnErrors = true;
            giveUp(command, GIVEN_UP);
            sendAgain.reset();
            if (recompute()) emitWhenStill();
            continue;
          }
        }
        if (err.kind === 'expired') expire();
        else if (to.resends !== false && !state.expired) sendAgain.schedule();
        for (const c of queue) {
          if (c.done) continue;
          c.failed = true;
          c.tell(false);
        }
        if (recompute()) emitWhenStill();
        break;
      }
    }
    if (mine === turn) sending = null;
  })();
  return sending;
}

// Sends again what was not saved. `done` settles to {ok, saved, refused, pending} once the answers are
// in, ok meaning that all of it was saved; the other fields are what is known at once.
export function retry() {
  if (leaving) return { ok: false, saved: 0, pending: 0, done: Promise.resolve({ ok: false, saved: 0, refused: 0, pending: 0 }) };
  const waiting = queue.filter((c) => c.failed && !c.done);
  const reachable = state.online && !!owner;
  if (reachable) for (const c of waiting) c.failed = false;
  if (recompute()) emitWhenStill();
  const done = pump().then(() => {
    const saved = waiting.filter((c) => c.done).length;
    const refused = waiting.filter((c) => c.refused).length;
    const pending = waiting.length - saved - refused;
    return { ok: !refused && !pending, saved, refused, pending };
  });
  return { ok: reachable, saved: reachable ? waiting.length : 0, pending: reachable ? 0 : waiting.length, done };
}

export async function uploadPicture(file) {
  if (!canChange('profile') || !owner) return { ok: false, blocked: true };
  const mine = turn;
  try {
    const snapshot = await source.upload(file, owner);
    if (mine === turn) receive(snapshot, false);
    return { ok: true };
  } catch (err) {
    if (mine === turn) {
      if (err.kind === 'expired') expire();
      if (err.snapshot) receive(err.snapshot, false);
    }
    return { ok: false, code: err.code };
  }
}

export function toggleTick(rowKey) {
  const find = (key) => state.snapshot.shop.find((r) => r.row === key);
  const row = find(renamed.get(rowKey)) ?? find(rowKey);
  if (!row) return { ok: false, missing: true };
  return row.ticked
    ? send('shop.untick', { row: row.row }, { label: row.name })
    : send('shop.tick', { row: row.row, amount: [row.amount, row.unit].filter(Boolean).join(' ') }, { label: row.name });
}

const kitchenItem = (id) => state.snapshot.kitchen.find((i) => i.id === id);
// What kitchen.create and kitchen.update take: the whole item as the person may set it.
const itemArgs = ({ id, name, place, useSoon, kind, amount, unit, level }) => ({ id, name, place, useSoon, kind, amount, unit, level });
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
// Only what differs is sent: a page holding an old copy must not undo what somebody else changed.
const differing = (was, is) => Object.fromEntries(Object.entries(is).filter(([key, value]) => !same(was?.[key], value)));

export function changeCount(id, delta) {
  const item = kitchenItem(id);
  if (!item) return { ok: false, missing: true };
  const now = Math.max(0, item.amount + delta);
  return send('kitchen.step', { id, was: item.amount, now }, { label: item.name });
}

export function setLevel(id, level) {
  const item = kitchenItem(id);
  if (!item) return { ok: false, missing: true };
  if (item.level === level) return { ok: true };
  return send('kitchen.update', { id, level }, { label: item.name, offline: true });
}

export function setTaste(dish, mark) {
  return send('taste.set', { dish, mark: mark || null }, { label: dishOf(dish)?.name ?? dish });
}

// ---- reading

const dayMs = 864e5;
const addDays = (date, n) => new Date(Date.parse(date) + n * dayMs).toISOString().slice(0, 10);
// 0 is Monday.
export const weekdayOf = (date) => (new Date(date).getUTCDay() + 6) % 7;

export const today = () => state.snapshot.today;

export function dayOf(date) {
  const i = weekdayOf(date);
  const meals = state.snapshot.days.find((d) => d.date === date)?.meals ?? [];
  const order = BY_TIME[i >= 5 ? 'weekend' : 'weekday'];
  return {
    date, weekday: WEEKDAYS[i], short: WEEKDAYS_SHORT[i],
    meals: [...meals].sort((a, b) => order.indexOf(a.slot) - order.indexOf(b.slot))
      .map((m) => ({ id: `m-${date}-${m.slot}`, slot: m.slot, dish: m.dish, isMain: m.slot === 'main' })),
  };
}

// The seven days of this week, or of the one `offset` weeks away, from the person's first day of the
// week. Null before the first snapshot and for a week the snapshot does not reach.
export function week(offset = 0) {
  const { today: now, daysFrom, daysTo, me } = state.snapshot;
  if (!now) return null;
  const first = me.settings.weekStart === 'sunday' ? 6 : 0;
  const from = addDays(now, offset * 7 - ((weekdayOf(now) - first + 7) % 7));
  if (from > daysTo || addDays(from, 6) < daysFrom) return null;
  return [0, 1, 2, 3, 4, 5, 6].map((n) => dayOf(addDays(from, n)));
}

const dishMaps = new WeakMap();
export function dishOf(id) {
  const { dishes } = state.snapshot;
  if (!dishMaps.has(dishes)) {
    dishMaps.set(dishes, new Map(dishes.map((d) => [d.id, { ...d, nutrition: { kcal: d.kcal, proteinG: d.protein, fibreG: d.fibre, fatG: d.fat, carbG: d.carb } }])));
  }
  return dishMaps.get(dishes).get(id);
}

// One portion's figures, each null when the dish does not say.
export function mealNutrition(meal) {
  const n = dishOf(meal.dish)?.nutrition ?? {};
  const round = (v) => (v == null ? null : Math.round(v));
  return { kcal: round(n.kcal), proteinG: round(n.proteinG), fibreG: round(n.fibreG), fatG: round(n.fatG), carbG: round(n.carbG) };
}

// A day is named by its date. A number is a position in state.days: that branch goes with state.days.
const mealsOn = (day) => dayOf(typeof day === 'number' ? state.days[day].date : day).meals;

export function dayTotals(day) {
  const meals = mealsOn(day);
  const sum = { kcal: 0, proteinG: 0, fibreG: 0, fatG: 0, carbG: 0 };
  for (const meal of meals) {
    const n = mealNutrition(meal);
    for (const k of Object.keys(sum)) sum[k] += n[k] ?? 0;
  }
  return { ...sum, meals: meals.length };
}

// Each nutrient as a percent of a day's need: from the day's food, and from each supplement of mine.
export function vitamins(day) {
  const meals = mealsOn(day);
  if (!meals.length) return null;
  const taken = supplementsOf();
  const dishes = meals.map((m) => dishOf(m.dish)?.vitamins ?? {});
  return nutrients.map(({ key, label, need }) => {
    const food = Math.round((dishes.reduce((sum, v) => sum + (v[key] ?? 0), 0) * 100) / need);
    const added = Object.fromEntries(taken.map((s) => [s.id, Math.round(((s.amounts[key] || 0) * s.perDay * 100) / need)]));
    return { key, label, need, food, added, total: Object.values(added).reduce((a, b) => a + b, food) };
  });
}

export function shopProgress(listIds = state.snapshot.lists.map((l) => l.id)) {
  const rows = state.snapshot.shop.filter((r) => listIds.includes(r.list));
  return { done: rows.filter((r) => r.ticked).length, total: rows.length };
}

export const standing = (item) => item.standing;
export const levels = LEVELS;

export function standingCounts() {
  const counts = { enough: 0, 'buy-more': 0, 'might-run-short': 0, 'not-in-plan': 0 };
  for (const item of state.snapshot.kitchen) counts[item.standing]++;
  return counts;
}
export const missingCount = () => standingCounts()['buy-more'];

// A use-soon item sits in the use-soon group only; its place stays on the item.
const grouped = (items) => {
  const groups = { useSoon: [], fridge: [], freezer: [], pantry: [] };
  for (const item of items) groups[item.useSoon ? 'useSoon' : item.place].push(item);
  return groups;
};
export const kitchenGroups = () => grouped(state.snapshot.kitchen);

export const supplementsOf = (id = state.snapshot.me.id) => state.snapshot.supplements.filter((s) => s.takers.includes(id));

// A member's daily targets, in the names mealNutrition and dayTotals use; each null until known.
export function targets(id = state.snapshot.me.id) {
  const t = state.snapshot.people.find((p) => p.id === id)?.targets;
  return t ? targetsOf(t) : { kcal: null, proteinG: null, fibreG: null };
}

// ---- the state

const firstNameOf = (name) => name.trim().split(/\s+/)[0] ?? '';
const targetsOf = (t) => ({ kcal: t.kcal, proteinG: t.protein, fibreG: t.fibre });

function view() {
  const s = structuredClone(server ?? EMPTY);
  // A snapshot without these has not got them yet; null days did not load.
  const plan = server ? (s.days === null ? 'error' : s.days !== undefined) : loadFailed && 'error';
  const ready = { plan, shop: !!server && !!s.shop, stock: !!server && !!s.kitchen };
  for (const [key, value] of Object.entries(EMPTY)) s[key] ??= structuredClone(value);
  for (const command of queue) {
    try {
      applyCommand(s, command);
      command.patch?.(s);
    } catch {
      // Stored text may be anything, and one command that cannot be replayed must not stop the page drawing
      // or being sent: the server has the last word on it.
    }
  }
  const unsaved = new Map(queue.filter((c) => c.failed && !c.done).map((c) => [c.key, { id: c.id, kind: c.kind, key: c.key, label: c.label }]));
  return { snapshot: s, ready, unsaved: [...unsaved.values()] };
}

// Rebuilds the state, keeping the old object wherever nothing changed, and says whether anything did.
function recompute() {
  const next = view();
  const s = next.snapshot;
  let changed = false;
  const keep = (holder, key, value) => {
    if (JSON.stringify(holder[key]) === JSON.stringify(value)) return;
    holder[key] = value;
    changed = true;
  };
  state.snapshot ??= {};
  for (const key of Object.keys(s)) keep(state.snapshot, key, s[key]);
  keep(state, 'ready', next.ready);
  keep(state, 'unsaved', next.unsaved);
  adapt(keep);
  return changed;
}

// ---- for the screens that still read the earlier shapes; delete each with its last reader

// The Monday-first week holding today, as state.days, and the other parts in the names board, dish,
// shop, kitchen and account read.
function adapt(keep) {
  const s = state.snapshot;
  const thisWeek = week(0);
  const days = [0, 1, 2, 3, 4, 5, 6].map((i) => thisWeek?.find((d) => weekdayOf(d.date) === i) ?? { date: '', weekday: WEEKDAYS[i], short: WEEKDAYS_SHORT[i], meals: [] });
  const people = s.people.map((p) => ({
    id: p.id, name: p.name, firstName: firstNameOf(p.name), role: p.role, picture: p.picture, targets: targetsOf(p.targets),
    ...(p.id === s.me.id && { email: s.me.email, timeZone: s.me.timeZone }),
  }));
  const profile = { id: s.me.id, name: s.me.name, firstName: firstNameOf(s.me.name), email: s.me.email, timeZone: s.me.timeZone, picture: people.find((p) => p.id === s.me.id)?.picture ?? null };
  keep(state, 'me', s.me.id);
  keep(state, 'days', days);
  keep(state, 'todayIndex', s.today ? weekdayOf(s.today) : 0);
  keep(state, 'people', people);
  keep(state, 'profile', profile);
  keep(state, 'settings', { ...s.me.settings });
  keep(state, 'taste', Object.fromEntries(s.taste.map((t) => [t.dish, t.mark])));
  keep(state, 'lists', s.lists);
  keep(state, 'shop', s.shop.map((r) => ({
    id: r.row, list: r.list, name: r.name, qty: r.amount, unit: r.unit, done: r.ticked,
    needs: r.needs.map((n) => ({ dish: n.dishId, day: weekdayOf(n.date) })),
  })));
  keep(state, 'stock', s.kitchen.map((i) => ({ ...i, count: i.amount })));
  keep(state, 'supplements', structuredClone(s.supplements));

  const override = Object.fromEntries(Object.entries(targetsOf(s.me.overrides)).filter(([, v]) => v != null));
  const body = s.me.body && { ...s.me.body, override: Object.keys(override).length ? override : null };
  if (JSON.stringify(body) !== JSON.stringify(goals.value ?? null)) goals.value = body && Object.assign(goals.value ?? {}, body);
}

export const person = (id = state.me) => state.people.find((p) => p.id === id);
export const household = () => state.people.map(({ id, name, firstName, role, picture, targets: t }) => ({ id, name, firstName, role, picture, targets: { ...t } }));
export const stockGroups = () => grouped(state.stock);

// "Cook Tuesday, reheat Thursday" on the cooking day, "Uses leftover from Tuesday" on the other.
export function batchNote(dishId, dayIndex) {
  const b = dishOf(dishId)?.batch;
  if (!b) return null;
  const name = (i) => state.days[i].weekday;
  if (dayIndex === b.cookDay) return { relation: 'cooked-for', day: b.eatDay, text: `Cook ${name(b.cookDay)}, reheat ${name(b.eatDay)}` };
  if (dayIndex === b.eatDay) return { relation: 'uses-leftover-from', day: b.cookDay, text: `Uses leftover from ${name(b.cookDay)}` };
  return null;
}

export const goalsOf = (id = state.me) => (id === state.me && goals.value) || undefined;
export const reloadPlan = reload;

// Screens change objects in place inside `apply`; what differs afterwards is what gets sent.
export function save({ kind, label }, apply) {
  if (!canChange(kind)) return { ok: false, blocked: true };
  const read = () => structuredClone({ settings: state.settings, goals: goals.value, people: state.people, stock: state.stock });
  const before = read();
  apply();
  const after = read();
  const changes = [];
  const add = (type, args, patch) => changes.push({ type, args, label, patch });
  if (!same(before.settings, after.settings)) add('me.settings', differing(before.settings, after.settings));
  if (before.goals && after.goals) {
    const { override: was, ...bodyWas } = before.goals;
    const { override: is, ...body } = after.goals;
    const mine = after.people.find((p) => p.id === state.me).targets;
    // The targets that follow from the body are worked out by the server; show the screen's until then.
    const patch = (s) => Object.assign(s.people.find((p) => p.id === s.me.id)?.targets ?? {}, { kcal: mine.kcal, protein: mine.proteinG, fibre: mine.fibreG });
    if (!same(bodyWas, body)) add('me.body', body, patch);
    if (!same(was, is)) add('me.targets', { kcal: is?.kcal ?? null, protein: is?.proteinG ?? null, fibre: is?.fibreG ?? null }, patch);
  }
  for (const p of after.people) {
    if (before.people.find((q) => q.id === p.id)?.role !== p.role) add('member.role', { person: p.id, role: p.role });
  }
  for (const item of after.stock) {
    const old = before.stock.find((i) => i.id === item.id);
    if (same(old, item)) continue;
    const counted = item.kind === 'count';
    const whole = itemArgs({ ...item, amount: counted ? item.count : null, unit: counted ? item.unit : '', level: counted ? null : item.level });
    if (!old) add('kitchen.create', whole);
    else {
      const changed = differing(itemArgs(old), whole);
      if (Object.keys(changed).length) add('kitchen.update', { id: item.id, ...changed });
    }
  }
  if (!changes.length) return { ok: true };
  const result = enqueue(changes);
  // The kitchen shows a banner of its own; the account pages have only what they are told.
  if (kind !== 'stock') sayIfUnsaved(result);
  return result.ok ? { ok: true } : { ok: false, queued: true };
}

// The screens read the result at once, before the send has failed.
function sayIfUnsaved(result) {
  const waiting = () => queue.some((c) => c.failed && !c.done);
  if (result.ok) result.saved.then((ok) => { if (!ok && waiting()) notice({ kind: 'unsaved', message: 'Not saved' }); });
  return result;
}

export function saveProfile({ firstName, ...patch }) {
  const changed = differing(state.profile, patch);
  if (!Object.keys(changed).length) return { ok: true };
  return sayIfUnsaved(send('me.profile', changed, { label: 'Profile' }));
}

export function removeSupplement(id) {
  const index = state.snapshot.supplements.findIndex((s) => s.id === id);
  if (index < 0) return { ok: false, missing: true };
  const item = structuredClone(state.snapshot.supplements[index]);
  const result = sayIfUnsaved(send('supplement.remove', { id }, { label: item.name }));
  const undo = () => sayIfUnsaved(send('supplement.restore', { id }, {
    label: item.name,
    patch: (s) => { if (!s.supplements.some((x) => x.id === id)) s.supplements.splice(index, 0, structuredClone(item)); },
  }));
  return { ...result, undo };
}

export function removeStock(id) {
  const index = state.snapshot.kitchen.findIndex((i) => i.id === id);
  if (index < 0) return { ok: false, missing: true };
  const item = structuredClone(state.snapshot.kitchen[index]);
  const result = send('kitchen.remove', { id }, { label: item.name });
  if (!result.blocked) state.undo = { item, index };
  return result;
}

export function undoRemove() {
  if (!state.undo) return false;
  const { item, index } = state.undo;
  const result = send('kitchen.restore', { id: item.id }, {
    label: item.name,
    patch: (s) => { if (s.kitchen && !s.kitchen.some((x) => x.id === item.id)) s.kitchen.splice(index, 0, structuredClone(item)); },
  });
  if (result.blocked) return false;
  state.undo = null;
  return true;
}

// Fills this week's days that have no meals.
export function planEmptyDays() {
  const dates = state.days.filter((d) => d.date && !d.meals.length).map((d) => d.date).sort();
  const result = send('plan.fill', { dates }, { label: 'The plan' });
  return result.blocked ? result : { ...result, filled: dates.length };
}

recompute();
