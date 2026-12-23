import {
  TODAY_INDEX, people, goals, supplements, settings, dishById, buildDay, initialTaste,
  shopLists, buildShopping, buildStock, standingOf, vitaminsForDay, LEVELS,
} from './data.js';

// The address hash carries a route and a state flag, in any of three forms:
//   #day/2                 route only
//   #offline               state flag only (the bare name)
//   #day/2?state=offline   route plus state flag (also #state=offline, #day/2&state=offline)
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

// How far the "far" flag pushes Alex's numbers: well over on energy and protein, far under on fibre.
const FAR = { kcal: 1.5, proteinG: 1.15, fibreG: 0.35 };
// What a person can still change without a connection.
const OFFLINE_OK = ['tick', 'count'];
const EMPTY_DAYS = { emptyday: [4], halfplanned: [4, 5, 6] };
const ARRIVAL_MS = { plan: 1200, shop: 2800, stock: 4400 };

let state;
let timers = [];
const listeners = new Set();
let seq = 0;

export const getState = () => state;
export function subscribe(fn) {
  listeners.add(fn);
  return () => listeners.delete(fn);
}
export function emit() {
  for (const fn of [...listeners]) fn(state);
}

let holds = 0;
// A page or sheet that is moving holds updates back, so that they do not stutter it.
export function hold() { holds++; }
export function release() { if (holds) holds--; }

const later = (fn, ms) => {
  const t = setTimeout(fn, ms);
  if (t.unref) t.unref();
  timers.push(t);
};

export function init(hash = typeof location === 'undefined' ? '' : location.hash) {
  timers.forEach(clearTimeout);
  timers = [];
  const { route, flag } = parseHash(hash);
  const empty = flag === 'empty';
  const days = [0, 1, 2, 3, 4, 5, 6].map((i) => {
    const day = buildDay(i);
    if (empty || (EMPTY_DAYS[flag] || []).includes(i)) day.meals = [];
    return day;
  });
  state = {
    flag, route,
    me: 'alex',
    todayIndex: TODAY_INDEX,
    online: flag !== 'offline',
    mended: flag !== 'unsaved',
    ready: { plan: true, shop: true, stock: true },
    days,
    taste: empty ? {} : { ...initialTaste },
    lists: shopLists.map((l) => ({ ...l })),
    shop: empty || flag === 'noshopping' ? [] : buildShopping(),
    stock: empty ? [] : buildStock(),
    unsaved: [],
    undo: null,
    changedMeals: [],
    profile: { ...people[0] },
    settings: { ...settings },
    supplements: empty || flag === 'nosupplements' ? [] : structuredClone(supplements),
  };
  if (flag === 'loading') {
    state.ready = { plan: false, shop: false, stock: false };
    for (const [part, ms] of Object.entries(ARRIVAL_MS)) later(() => { state.ready[part] = true; emit(); }, ms);
  }
  if (flag === 'error') state.ready.plan = 'error';
  if (flag === 'replacing') later(replacePlan, 2500);
  emit();
}

if (typeof window !== 'undefined') {
  // A route change must not wipe ticks and counts; only a different state flag restarts.
  window.addEventListener('hashchange', () => {
    const next = parseHash(location.hash);
    // A move between pages changes no data, so it redraws nothing.
    if (next.flag === state.flag) state.route = next.route; else init();
  });
  init();
}

// ---- people and targets

export const person = (id = 'alex') => people.find((p) => p.id === id);
export const household = () => people.map((p) => ({ id: p.id, name: p.name, firstName: p.firstName, role: p.role, targets: targets(p.id) }));
export const supplementsOf = (id = 'alex') => state.supplements.filter((s) => s.takers.includes(id));
export const goalsOf = (id = 'alex') => goals[id];

export function targets(id = 'alex') {
  const t = { ...person(id).targets };
  if (id === 'alex' && state.flag === 'notarget') t.fibreG = null;
  return t;
}

// ---- derived values

export const dishOf = (id) => (Object.hasOwn(dishById, id) ? dishById[id] : undefined);

// A meal's portion for the signed-in person.
export function mealNutrition(meal) {
  const n = dishById[meal.dish].nutrition;
  const far = state.flag === 'far';
  const f = (key) => Math.round(n[key] * (far && FAR[key] ? FAR[key] : 1));
  return { kcal: f('kcal'), proteinG: f('proteinG'), fibreG: f('fibreG'), fatG: n.fatG, carbG: n.carbG };
}

export function dayTotals(index) {
  const meals = state.days[index].meals;
  const sum = { kcal: 0, proteinG: 0, fibreG: 0, fatG: 0, carbG: 0 };
  for (const meal of meals) {
    const n = mealNutrition(meal);
    for (const k of Object.keys(sum)) sum[k] += n[k];
  }
  return { ...sum, meals: meals.length };
}

export function vitamins(index) {
  if (!state.days[index].meals.length) return null;
  const taken = supplementsOf(state.me);
  return vitaminsForDay(index).map((v) => {
    const added = Object.fromEntries(taken.map((s) => [s.id, Math.round(((s.amounts[v.key] || 0) * s.perDay * 100) / v.need)]));
    return { ...v, added, total: Object.values(added).reduce((a, b) => a + b, v.food) };
  });
}

// "Cook Tuesday, reheat Thursday" on the cooking day, "Uses leftover from Tuesday" on the other.
export function batchNote(dishId, dayIndex) {
  const b = dishOf(dishId)?.batch;
  if (!b) return null;
  const name = (i) => state.days[i].weekday;
  if (dayIndex === b.cookDay) return { relation: 'cooked-for', day: b.eatDay, text: `Cook ${name(b.cookDay)}, reheat ${name(b.eatDay)}` };
  if (dayIndex === b.eatDay) return { relation: 'uses-leftover-from', day: b.cookDay, text: `Uses leftover from ${name(b.cookDay)}` };
  return null;
}

export const neededFor = (item) => item.needs.map((n) => `${dishById[n.dish].name} (${state.days[n.day].short})`);

export function shopProgress(listIds = state.lists.map((l) => l.id)) {
  const items = state.shop.filter((s) => listIds.includes(s.list));
  return { done: items.filter((s) => s.done).length, total: items.length };
}

export const standing = standingOf;
export const levels = LEVELS;

export function standingCounts() {
  const counts = { enough: 0, 'buy-more': 0, 'might-run-short': 0, 'not-in-plan': 0 };
  for (const item of state.stock) counts[standingOf(item)]++;
  return counts;
}
export const missingCount = () => standingCounts()['buy-more'];

// A use-soon item sits in the use-soon group only; its place stays on the item.
export function stockGroups() {
  const groups = { useSoon: [], fridge: [], freezer: [], pantry: [] };
  for (const item of state.stock) groups[item.useSoon ? 'useSoon' : item.place].push(item);
  return groups;
}

// ---- saving

export const isOffline = () => !state.online;
export const canChange = (kind) => state.online || OFFLINE_OK.includes(kind);
export const isUnsaved = (key) => state.unsaved.some((e) => e.key === key);

// Applies the change at once. If the save cannot go through, the change stays shown and joins the retry queue.
export function save({ kind, key, label }, apply) {
  if (!canChange(kind)) return { ok: false, blocked: true };
  apply();
  const failing = !state.online || !state.mended;
  if (failing) {
    state.unsaved = state.unsaved.filter((e) => e.key !== key);
    state.unsaved.push({ id: ++seq, kind, key, label });
  } else {
    state.unsaved = state.unsaved.filter((e) => e.key !== key);
  }
  emit();
  return failing ? { ok: false, queued: true } : { ok: true };
}

// Offline keeps failing until the connection is back; a one-off failed save goes through on the first retry.
export function retry() {
  if (!state.online) { emit(); return { ok: false, pending: state.unsaved.length }; }
  state.mended = true;
  const saved = state.unsaved.length;
  state.unsaved = [];
  emit();
  return { ok: true, saved };
}

export function goOnline() {
  state.online = true;
  emit();
}

export function reloadPlan() {
  state.ready.plan = true;
  emit();
}

// ---- changes the screens make

export function toggleTick(itemId) {
  const item = state.shop.find((s) => s.id === itemId);
  if (!item) return { ok: false, missing: true };
  return save({ kind: 'tick', key: `tick:${itemId}`, label: item.name }, () => { item.done = !item.done; });
}

export function changeCount(stockId, delta) {
  const item = state.stock.find((s) => s.id === stockId);
  if (!item) return { ok: false, missing: true };
  return save({ kind: 'count', key: `count:${stockId}`, label: item.name }, () => { item.count = Math.max(0, item.count + delta); });
}

export function setLevel(stockId, level) {
  const item = state.stock.find((s) => s.id === stockId);
  if (!item) return { ok: false, missing: true };
  return save({ kind: 'count', key: `count:${stockId}`, label: item.name }, () => { item.level = level; });
}

export function setTaste(dishId, mark) {
  return save({ kind: 'taste', key: `taste:${dishId}`, label: dishOf(dishId)?.name ?? dishId }, () => {
    if (mark) state.taste[dishId] = mark; else delete state.taste[dishId];
  });
}

export function saveProfile(patch) {
  return save({ kind: 'profile', key: 'profile', label: 'Profile' }, () => { Object.assign(state.profile, patch); });
}

// The distinct supplement colours; a supplement beyond them is neutral.
const COLOURS = 4;

// A supplement keeps its colour for good, so adding or removing another never repaints it.
export function saveSupplement({ id = `supplement-${Date.now().toString(36)}`, ...fields }) {
  return save({ kind: 'supplement', key: `supplement:${id}`, label: fields.name }, () => {
    const known = state.supplements.find((s) => s.id === id);
    if (known) { Object.assign(known, fields); return; }
    const used = state.supplements.map((s) => s.colour);
    let colour = 0;
    while (colour < COLOURS && used.includes(colour)) colour++;
    state.supplements.push({ id, colour, ...fields });
  });
}

export function removeSupplement(id) {
  const index = state.supplements.findIndex((s) => s.id === id);
  if (index < 0) return { ok: false, missing: true };
  const item = state.supplements[index];
  const change = { kind: 'supplement', key: `supplement:${id}`, label: item.name };
  const result = save(change, () => { state.supplements.splice(index, 1); });
  const undo = () => save(change, () => { state.supplements.splice(index, 0, item); });
  return { ...result, undo };
}

export function removeStock(stockId) {
  const index = state.stock.findIndex((s) => s.id === stockId);
  if (index < 0) return { ok: false, missing: true };
  const [item] = state.stock.splice(index, 1);
  const result = save({ kind: 'stock', key: `stock:${stockId}`, label: item.name }, () => {});
  if (result.blocked) { state.stock.splice(index, 0, item); return result; }
  state.undo = { item, index };
  emit();
  return result;
}

export function undoRemove() {
  if (!state.undo) return false;
  const { item, index } = state.undo;
  state.stock.splice(index, 0, item);
  state.unsaved = state.unsaved.filter((e) => e.key !== `stock:${item.id}`);
  state.undo = null;
  emit();
  return true;
}

// Fills every day without meals from the week's plan and leaves planned days alone.
export function planEmptyDays() {
  if (!canChange('plan')) return { ok: false, blocked: true };
  let filled = 0;
  state.days.forEach((day, i) => {
    if (day.meals.length) return;
    day.meals = buildDay(i).meals;
    filled++;
  });
  if (!state.shop.length && state.flag !== 'noshopping') state.shop = buildShopping();
  emit();
  return { ok: true, filled };
}

// Another writer swaps two meals while the plan is open; the changed meals are marked.
export function replacePlan() {
  const swaps = [[3, 2, 'manti'], [4, 0, 'syrniki']];
  for (const [d, slot, dish] of swaps) {
    const meal = state.days[d].meals[slot];
    if (!meal) continue;
    meal.dish = dish;
    state.changedMeals.push(meal.id);
  }
  emit();
}

export function clearChanged() {
  state.changedMeals = [];
  emit();
}
