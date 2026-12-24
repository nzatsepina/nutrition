// The home screen on a small stand-in for the document, which counts every change made to it.
import assert from 'node:assert/strict';
import { beforeEach, mock, test } from 'node:test';

let writes = 0;

class Node {}
class Text extends Node {
  constructor(text) { super(); this.textContent = String(text); this.parent = null; }
  remove() { detach(this); }
}
const detach = (node) => {
  if (!node.parent) return;
  node.parent.childNodes = node.parent.childNodes.filter((k) => k !== node);
  node.parent = null;
};
class El extends Node {
  constructor(tag = 'div') {
    super();
    const names = new Set();
    Object.assign(this, { tag, childNodes: [], parent: null, root: false, attrs: {}, dataset: {}, listeners: {}, names });
    this.classList = {
      add: (...n) => n.forEach((x) => { writes++; names.add(x); }),
      remove: (...n) => n.forEach((x) => { writes++; names.delete(x); }),
      contains: (n) => names.has(n),
      toggle: (n, on = !names.has(n)) => (on ? this.classList.add(n) : this.classList.remove(n)),
    };
    this.style = { setProperty: (k, v) => { writes++; this.style[k] = String(v); } };
  }
  get className() { return [...this.names].join(' '); }
  set className(v) { writes++; this.names.clear(); v.split(/\s+/).filter(Boolean).forEach((n) => this.names.add(n)); }
  get children() { return this.childNodes.filter((k) => k instanceof El); }
  get firstChild() { return this.childNodes[0] ?? null; }
  get textContent() { return this.childNodes.map((k) => k.textContent).join(''); }
  set textContent(v) { this.replaceChildren(...(String(v) ? [new Text(v)] : [])); }
  set innerHTML(v) {}
  insertBefore(node, before) {
    writes++;
    detach(node);
    const at = before ? this.childNodes.indexOf(before) : this.childNodes.length;
    this.childNodes.splice(at, 0, node);
    node.parent = this;
  }
  append(...kids) { for (const k of kids) this.insertBefore(k, null); }
  replaceChildren(...kids) { writes++; for (const k of [...this.childNodes]) detach(k); this.append(...kids); }
  remove() { writes++; detach(this); }
  get isConnected() { return this.root || !!this.parent?.isConnected; }
  contains(other) { return other === this || this.children.some((k) => k.contains(other)); }
  setAttribute(k, v) { writes++; this.attrs[k] = String(v); }
  getAttribute(k) { return this.attrs[k] ?? null; }
  removeAttribute(k) { writes++; delete this.attrs[k]; }
  addEventListener(type, fn) { this.listeners[type] = fn; }
  click() { assert.ok(!this.disabled, 'clicked a disabled control'); this.focus(); this.listeners.click(); }
  focus() { if (this.isConnected) document.activeElement = this; }
  getBoundingClientRect() { return {}; }
  all(test) { return [...(test(this) ? [this] : []), ...this.children.flatMap((k) => k.all(test))]; }
  querySelector(selector) {
    const [, value] = /^\[data-f="(.*)"\]$/.exec(selector);
    return this.all((el) => el.dataset.f === value)[0] ?? null;
  }
}

const byId = {};
const body = Object.assign(new El('body'), { root: true });
const windowEvents = new EventTarget();
let hash = '';
Object.assign(globalThis, {
  Node,
  document: {
    body,
    activeElement: body,
    documentElement: new El('html'),
    createElement: (tag) => new El(tag),
    createTextNode: (text) => new Text(text),
    getElementById: (id) => {
      if (!byId[id]) body.append((byId[id] = new El()));
      return byId[id];
    },
  },
  addEventListener: windowEvents.addEventListener.bind(windowEvents),
  location: {
    pathname: '/', search: '',
    get hash() { return hash; },
    set hash(v) {
      const next = v && !v.startsWith('#') ? `#${v}` : v;
      if (next === hash) return;
      hash = next;
      windowEvents.dispatchEvent(new Event('hashchange'));
    },
  },
  history: { replaceState: (s, t, url) => { hash = url.includes('#') ? url.slice(url.indexOf('#')) : ''; } },
});
mock.timers.enable({ apis: ['setTimeout'] });

const store = await import('../../app/js/store.js');
const { mount } = await import('../../app/js/board.js');
const { toast } = await import('../../app/js/kit.js');

const TODAY = '2026-12-23'; // a Wednesday
const day = (n) => new Date(Date.parse(TODAY) + n * 864e5).toISOString().slice(0, 10);
const dish = (id, name, kcal) => ({ id, name, oneLine: '', serves: 2, kcal, protein: 20, fibre: 5, vitamins: {}, ingredients: [], steps: [], suits: [], removed: false, newToYou: false });

// Meals on Monday, Wednesday and Thursday of this week; the rest, and next week, empty.
function household({ targets = { kcal: 2000, protein: 90, fibre: 30 }, meals = [-2, 0, 1], change } = {}) {
  const s = {
    revision: 1, today: TODAY, daysFrom: day(-14), daysTo: day(14),
    days: Array.from({ length: 29 }, (_, i) => ({ date: day(i - 14), meals: meals.includes(i - 14) ? [{ slot: 'main', dish: 'soup' }] : [] })),
    me: { id: 'a', name: 'Alex Example', email: 'alex@example.com', timeZone: 'UTC', role: 'admin', settings: { appearance: 'system', weekStart: 'monday' }, body: null, overrides: { kcal: null, protein: null, fibre: null } },
    people: [{ id: 'a', name: 'Alex Example', picture: null, role: 'admin', targets }],
    dishes: [dish('soup', 'Lentil soup', 600), dish('rice', 'Rice bowl', 700)],
    taste: [], supplements: [], lists: [], shop: [], kitchen: [],
  };
  change?.(s);
  return s;
}

const settle = () => new Promise((r) => setImmediate(r));
let source;
let current;
let mounted = false;

async function open(snapshot = household(), route = '') {
  // Leaving a day for the bare address brings the board back to today.
  location.hash = `day/${TODAY}`;
  location.hash = '';
  current = snapshot;
  source = {
    sent: [],
    answer: async () => current,
    load: async () => current,
    send(command) { this.sent.push(command); return this.answer(); },
    listen(revision) { this.revision = revision; return () => {}; },
  };
  await store.start(source);
  // The page starts its store before it mounts the screens, so the first test does too.
  if (!mounted) { mounted = true; mount(); }
  location.hash = route;
  mock.timers.tick(1);
}

async function arrive(change) {
  current = structuredClone(current);
  current.revision++;
  change?.(current);
  source.revision(current.revision);
  await settle();
}

const { extra, sub, title, unit } = { extra: byId['hero-extra'], sub: byId['hero-sub'], title: byId['hero-title'], unit: byId['hero-unit'] };
const sheet = byId.sheet;
const find = (root, name) => root.all((el) => el.names.has(name));
const control = (name) => [sub, extra, sheet].flatMap((r) => r.all((el) => el.dataset.f === name))[0];
const labelled = (label) => [sub, extra, sheet].flatMap((r) => r.all((el) => el.getAttribute('aria-label') === label))[0];
const stripDay = () => find(sheet, 'bd-strip-day')[0].textContent;

// The box the messages go in is made once, so it stays and only what is in it goes.
beforeEach(() => { byId.layer?.all((el) => el.names.has('toast')).forEach((el) => el.remove()); });

test('the plan button asks for the empty days of the week shown that are not past', async () => {
  await open();
  control('plan').click();
  assert.deepEqual(source.sent.at(-1).args, { dates: [day(2), day(3), day(4)] });
  await settle();
  labelled('Next week').click();
  control('plan').click();
  assert.deepEqual(source.sent.at(-1).args, { dates: [5, 6, 7, 8, 9, 10, 11].map(day) });
});

test('a fill with no dishes to use says why', async () => {
  await open();
  source.answer = () => Promise.reject(Object.assign(new Error('refused'), { kind: 'refused', code: 'no-dishes', snapshot: current }));
  control('plan').click();
  await settle();
  assert.match(byId.layer.textContent, /No dishes to plan with/);
  byId.layer.all((el) => el.names.has('toast-action')).at(-1).click();
  assert.equal(location.hash, '#dishes');
});

const toasts = () => byId.layer.all((el) => el.names.has('toast'));
const said = () => toasts().at(-1)?.textContent ?? '';
const refusal = (code, snapshot = current) => Object.assign(new Error('refused'), { kind: 'refused', code, snapshot });

test('a refused change to a meal says why, naming the day and the meal', async () => {
  const cases = [
    [day(2), 'main', 'changed', /Lentil soup was not saved: somebody changed Friday’s dinner first/],
    [day(3), 'main', 'changed', /somebody changed Saturday’s lunch first/],
    [day(2), 'other', 'changed', /somebody changed Friday’s lunch first/],
    [day(0), 'breakfast', 'changed', /somebody changed today’s breakfast first/],
    [day(9), 'main', 'changed', /somebody changed the dinner on 1 Jan first/],
    [day(2), 'main', 'not-found', /that dish is gone/],
    [day(2), 'main', 'invalid', /that day can no longer be changed/],
  ];
  await open();
  for (const [date, slot, code, words] of cases) {
    source.answer = () => Promise.reject(refusal(code));
    store.send('meal.put', { date, slot, dish: 'soup', was: null }, { label: 'Lentil soup' });
    await settle();
    assert.match(said(), words, `${code} on ${date} ${slot}`);
  }
  source.answer = () => Promise.reject(refusal('invalid'));
  store.send('plan.fill', { dates: [day(2)] }, { label: 'The plan' });
  await settle();
  assert.match(said(), /The plan was not saved: those days have passed/);
});

test('a refusal of a change resent after the server was out of reach says why, and stays while other news waits', async () => {
  await open();
  source.answer = () => Promise.reject(new Error('unreachable'));
  store.send('meal.put', { date: day(2), slot: 'main', dish: 'rice', was: null }, { label: 'Rice bowl' });
  await settle();
  source.answer = () => Promise.reject(refusal('changed'));
  store.retry();
  await settle();
  await arrive((s) => { s.days[17].meals = [{ slot: 'main', dish: 'soup' }]; });
  assert.match(said(), /somebody changed Friday’s dinner first/);
  mock.timers.tick(5000);
  assert.match(said(), /Plan updated/);
});

test('without targets the figures stand alone, with no number made up', async () => {
  await open(household({ targets: { kcal: null, protein: null, fibre: null } }), `day/${TODAY}`);
  assert.equal(unit.textContent, 'kcal');
  assert.equal(find(extra, 'bd-line')[0].hidden, true);
  const all = `${extra.textContent} ${sheet.textContent}`;
  assert.doesNotMatch(all, /NaN|null|undefined|Infinity|of \d/);
  assert.equal(find(sheet, 'bd-tot').length, 3);
  assert.equal(find(sheet, 'track').length, 0, 'a chart was drawn against no target');
  const heights = find(extra, 'bd-col').map((c) => Number(c.style['--p']));
  assert.ok(heights.every((p) => p >= 0 && p <= 1), `bar heights ${heights}`);
});

test('a brand-new household has its doors, the dishes and a way to begin', async () => {
  await open(household({ targets: { kcal: null, protein: null, fibre: null }, meals: [], change: (s) => { s.dishes = []; } }));
  for (const words of ['Nothing to buy', 'No items', 'Dishes', 'No meals', 'Plan the week', 'Add what you have']) assert.ok(sheet.textContent.includes(words), words);
  assert.equal(unit.textContent, '');
});

test('nothing on the board is touched when what it shows has not changed', async () => {
  await open(household(), `day/${TODAY}`);
  writes = 0;
  await arrive((s) => { s.supplements = [{ id: 's', name: 'Iron', takers: [], amounts: {} }]; });
  location.hash = 'shop';
  location.hash = '';
  mock.timers.tick(1);
  assert.equal(writes, 0);
});

test('a change to one meal rebuilds that row alone and keeps the focus', async () => {
  await open(household({ change: (s) => { s.days[14].meals.unshift({ slot: 'breakfast', dish: 'rice' }); } }));
  const before = { door: control('shop'), strip: find(sheet, 'bd-strip')[0], breakfast: control(`m-${TODAY}-breakfast`), main: control(`m-${TODAY}-main`), column: find(extra, 'bd-col')[2] };
  before.main.focus();
  await arrive((s) => { s.days[14].meals[1].dish = 'rice'; });
  assert.equal(control('shop'), before.door);
  assert.equal(find(sheet, 'bd-strip')[0], before.strip);
  assert.equal(control(`m-${TODAY}-breakfast`), before.breakfast);
  assert.equal(find(extra, 'bd-col')[2], before.column);
  const main = control(`m-${TODAY}-main`);
  assert.notEqual(main, before.main);
  assert.equal(document.activeElement, main);
  assert.match(main.textContent, /Changed.*Rice bowl/);
});

test('a removed dish still shows on its meal', async () => {
  await open(household({ change: (s) => { s.dishes[0].removed = true; } }));
  assert.match(control(`m-${TODAY}-main`).textContent, /Lentil soup/);
});

test('a link by date opens that day, in whichever week it is, and a position in the week is no day', async () => {
  await open(household(), `day/${day(1)}`);
  assert.match(stripDay(), /Thursday.*24 Dec/);
  control('vitamins').click();
  assert.equal(location.hash, `#vitamins/${day(1)}`);
  await open(household(), 'day/4');
  assert.doesNotMatch(stripDay(), /Friday/);
  await open(household(), `day/${day(6)}`);
  assert.match(stripDay(), /Tuesday.*29 Dec/);
  assert.equal(title.textContent, 'Next week');
});

test('the arrow leads to next week and back, with its figures from the plan there', async () => {
  await open(household({ meals: [0, 7] }));
  labelled('Next week').click();
  assert.equal(title.textContent, 'Next week');
  assert.match(sub.textContent, /^1 of 7 days/);
  assert.match(stripDay(), /28 Dec/);
  labelled('This week').click();
  assert.equal(title.textContent, 'Week so far');
  assert.match(stripDay(), /^Today/);
});

test('there is no arrow to another week while this one did not load', async () => {
  await open(household({ change: (s) => { s.days = null; } }));
  assert.match(sheet.textContent, /This week didn’t load/);
  assert.equal(labelled('Next week'), undefined);
});

test('a first load that failed is said on the two tiles, which fill in once it works', async () => {
  await open();
  await store.start({ load: async () => { throw new Error('unreachable'); }, listen: () => () => {} });
  const tiles = () => control('shop').textContent + control('kitchen').textContent;
  assert.match(tiles(), /Shopping.*Did not load.*Kitchen.*Did not load/);
  await open();
  assert.doesNotMatch(tiles(), /Did not load/);
});

test('with no connection the sign says when the figures were last heard of', async () => {
  await open();
  let online;
  source.listen = (revision, heard) => { online = heard; return () => {}; };
  await store.start(source);
  assert.doesNotMatch(sheet.textContent, /Updated/);
  online(false);
  await settle();
  assert.match(sheet.textContent, /Offline · Updated \d\d:\d\d/);
});

test('a plan changed by somebody else does not cover a message that offers to undo', async () => {
  await open();
  toast('Rice removed', { action: { label: 'Undo' } });
  await arrive((s) => { s.days[17].meals = [{ slot: 'main', dish: 'soup' }]; });
  assert.equal(said(), 'Rice removedUndo');
  mock.timers.tick(5000);
  assert.match(said(), /Plan updated/);
});
