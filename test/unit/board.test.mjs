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
mock.timers.enable({ apis: ['Date', 'setTimeout'], now: Date.UTC(2026, 11, 23, 12) });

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
    taste: [], supplements: [], lists: [], shop: [], kitchen: [], eaten: [],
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
    send(command) { this.sent.push(command); return this.answer(command); },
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
  await open(household({ targets: { kcal: null, protein: null, fibre: null }, change: (s) => { s.eaten = [record(day(-2), 'main')]; } }), `day/${TODAY}`);
  assert.equal(unit.textContent, 'kcal');
  assert.equal(find(extra, 'bd-line')[0].hidden, true);
  const all = `${extra.textContent} ${sheet.textContent}`;
  assert.doesNotMatch(all, /NaN|null|undefined|Infinity|of \d/);
  assert.equal(find(sheet, 'bd-tot').length, 3);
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

test('a change to one meal redraws that row in place and keeps the focus', async () => {
  await open(household({ change: (s) => { s.days[14].meals.unshift({ slot: 'breakfast', dish: 'rice' }); } }));
  const before = { door: control('shop'), strip: find(sheet, 'bd-strip')[0], breakfast: control(`m-${TODAY}-breakfast`), main: control(`m-${TODAY}-main`), column: find(extra, 'bd-col')[2] };
  before.main.focus();
  await arrive((s) => { s.days[14].meals[1].dish = 'rice'; });
  assert.equal(control('shop'), before.door);
  assert.equal(find(sheet, 'bd-strip')[0], before.strip);
  assert.equal(control(`m-${TODAY}-breakfast`), before.breakfast);
  assert.equal(find(extra, 'bd-col')[2], before.column);
  const main = control(`m-${TODAY}-main`);
  assert.equal(main, before.main);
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
  assert.equal(extra.all((el) => el.names.has('bd-stat-val'))[0].textContent, '20');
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

/* ---------- what was eaten ---------- */

const PLANNED = { dish: 'soup', name: 'Lentil soup', kcal: 600 };
const food = (kcal) => ({ kcal, protein: 20, fibre: 5, fat: null, carb: null, vitamins: {} });
function record(date, slot, over = {}) {
  return { id: `${date}:${slot}`, date, slot, mark: `mark-${date}-${slot}`, state: 'eaten', dish: 'soup', name: 'Lentil soup', portion: 1, food: food(600), planned: PLANNED, ...over };
}
const cake = (date) => record(date, null, { id: 'cake', dish: null, name: 'Cake', food: food(300), planned: null });
const twoMeals = (s) => { for (const d of s.days) if (d.meals.length) d.meals.unshift({ slot: 'breakfast', dish: 'soup' }); };

// A server that keeps what it is sent.
function keeping() {
  source.answer = async (command) => {
    current = structuredClone(current);
    current.revision++;
    store.applyCommand(current, command);
    return current;
  };
}

const circle = (date, slot) => control(`tick:m-${date}-${slot}`);
const pressed = (date) => ['breakfast', 'main'].map((slot) => circle(date, slot).getAttribute('aria-pressed'));
// What the totals say: a line folded away keeps its old words, out of sight.
const shown = (el) => (el.names?.has('off') ? '' : el.children?.length ? el.childNodes.map(shown).join('') : el.textContent);
const totalsText = () => shown(find(sheet, 'bd-totals')[0]);
const folds = () => find(sheet, 'bd-fold');
const column = (i) => find(extra, 'bd-col')[i];
const eatenShare = (i) => column(i).all((el) => el.names.has('bd-bar'))[0].style['--eat'];

async function openDay(date, change, meals) {
  await open(household({ meals, change: (s) => { twoMeals(s); change?.(s); } }), `day/${date}`);
  keeping();
}

test('a day part marked shows what was eaten, what is still planned and how far from the plan it is', async () => {
  await openDay(TODAY, (s) => { s.eaten = [record(TODAY, 'breakfast', { portion: 0.5 })]; });
  assert.deepEqual(pressed(TODAY), ['true', 'false']);
  assert.match(control(`m-${TODAY}-breakfast`).textContent, /½ portion/);
  assert.match(totalsText(), /Calories eaten300 of 2,000 kcal600 still planned/);
  assert.match(totalsText(), /The plan was 1,200 kcal, so 300 less/);
  assert.equal(eatenShare(2), `${(300 / 900) * 100}%`);
  assert.equal(sub.textContent, '0 of 2 days ticked');
});

test('a finished day is solid and averaged, with its extra, and a day not ticked stays out', async () => {
  await openDay(day(-2), (s) => {
    s.eaten = [record(day(-2), 'breakfast'), record(day(-2), 'main', { dish: 'rice', name: 'Rice bowl', food: food(700) }), cake(day(-2))];
  });
  assert.equal(sub.textContent, '1 of 2 days ticked');
  assert.equal(byId['hero-fig'].textContent, '1,600');
  assert.equal(eatenShare(0), '100%');
  assert.match(totalsText(), /1,600 of 2,000 kcal.*so 400 more/);
  assert.doesNotMatch(totalsText(), /not ticked|still planned/);
  assert.match(control(`m-${day(-2)}-main`).textContent, /Rice bowl.*Planned: Lentil soup/);
  assert.match(control('extra:cake').textContent, /Extra.*Cake.*Rough estimate/);
  assert.equal(control('rest'), undefined);
});

test('no difference from the plan is shown where it is not known', async () => {
  await openDay(day(-2), (s) => { s.eaten = [record(day(-2), 'main', { dish: 'rice', name: 'Rice bowl', food: food(null) })]; });
  assert.doesNotMatch(totalsText(), /The plan was/);
});

test('no difference from the plan is shown on a day with nothing planned', async () => {
  await openDay(day(-2), (s) => { s.eaten = [cake(day(-2))]; }, []);
  assert.match(totalsText(), /Calories eaten300/);
  assert.doesNotMatch(totalsText(), /The plan was/);
});

test('a tap marks a meal in the same circle, and another takes it back', async () => {
  await openDay(TODAY);
  const mark = circle(TODAY, 'main');
  const bar = column(2).all((el) => el.names.has('bd-bar'))[0];
  mark.click();
  assert.equal(circle(TODAY, 'main'), mark);
  assert.equal(mark.getAttribute('aria-pressed'), 'true');
  assert.equal(document.activeElement, mark);
  assert.equal(column(2).all((el) => el.names.has('bd-bar'))[0], bar);
  await settle();
  mark.click();
  assert.equal(mark.getAttribute('aria-pressed'), 'false');
  assert.equal(source.sent.at(-1).type, 'eaten.remove');
  assert.equal(said(), '', 'a plain tick needs no Undo');
  await settle();
});

test('taking back more than a plain tick offers Undo', async () => {
  await openDay(TODAY, (s) => { s.eaten = [record(TODAY, 'main', { state: 'skipped', food: null })]; });
  assert.equal(circle(TODAY, 'main').getAttribute('aria-label'), 'Lentil soup, skipped');
  circle(TODAY, 'main').click();
  await settle();
  byId.layer.all((el) => el.names.has('toast-action')).at(-1).click();
  assert.match(control(`m-${TODAY}-main`).textContent, /Skipped/);
  await settle();
});

test('a line of the totals folds away with its words, and Untick opens it again', async () => {
  await openDay(TODAY);
  circle(TODAY, 'breakfast').click();
  await settle();
  const before = folds();
  circle(TODAY, 'main').click();
  await settle();
  assert.deepEqual(folds(), before, 'the lines stay, to fold in place');
  assert.doesNotMatch(totalsText(), /still planned/);
  assert.match(before[0].textContent, /still planned/);
  circle(TODAY, 'main').click();
  await settle();
  assert.deepEqual(folds(), before);
  assert.match(totalsText(), /still planned/);
});

test('another day opened has its lines in place at once, with nothing left to fold', async () => {
  await openDay(TODAY);
  const before = folds();
  control('next').click();
  assert.ok(folds().length);
  for (const f of folds()) assert.ok(!before.includes(f));
});

test('a meal recorded in a slot that left the plan still shows', async () => {
  await openDay(day(-1), (s) => { s.eaten = [record(day(-1), 'main')]; });
  assert.match(control(`m-${day(-1)}-main`).textContent, /Lentil soup/);
});

test('an unmarked past day is ticked whole, and Undo takes it back', async () => {
  await openDay(day(-2));
  assert.match(totalsText(), /1,200 not ticked/);
  assert.match(control('rest').textContent, /Tick all/);
  control('rest').focus();
  control('rest').click();
  assert.deepEqual(pressed(day(-2)), ['true', 'true']);
  assert.equal(document.activeElement, control('extra'));
  await settle();
  byId.layer.all((el) => el.names.has('toast-action')).at(-1).click();
  assert.deepEqual(pressed(day(-2)), ['false', 'false']);
  await settle();
});

test('Tick the rest leaves what was marked after the page was drawn', async () => {
  await openDay(day(-2));
  await arrive((s) => { s.eaten = [record(day(-2), 'breakfast', { portion: 0.5 })]; });
  assert.match(control('rest').textContent, /Tick the rest/);
  const before = source.sent.length;
  control('rest').click();
  await settle();
  assert.deepEqual(source.sent.slice(before).map((c) => c.args.id), [`${day(-2)}:main`]);
});

test('a day ahead has no circles and keeps the pencil', async () => {
  await openDay(day(1));
  assert.equal(circle(day(1), 'main'), undefined);
  assert.ok(control(`edit:m-${day(1)}-main`));
  assert.equal(control('extra'), undefined);
  assert.match(totalsText(), /Calories1,200 of 2,000 kcal800 under/);
});

test('a day with nothing planned offers an extra, and lists it', async () => {
  await openDay(day(-1));
  assert.match(sheet.textContent, /No meals.*Something extra/);
  await arrive((s) => { s.eaten = [cake(day(-1))]; });
  assert.doesNotMatch(sheet.textContent, /No meals/);
  assert.match(control('extra:cake').textContent, /Cake/);
  assert.match(totalsText(), /300 of 2,000 kcal/);
});

test('the day arrows cross the week’s edge, as far as the days the server sends', async () => {
  await openDay(day(-2));
  control('prev').click();
  assert.equal(location.hash, `#day/${day(-3)}`);
  assert.match(stripDay(), /Sunday.*20 Dec/);
  assert.match(title.textContent, /^Week of/);
  control('next').click();
  assert.match(stripDay(), /Monday.*21 Dec/);
  await openDay(day(-14));
  assert.ok(control('prev').disabled);
  await openDay(day(14));
  assert.ok(control('next').disabled);
});

test('a mark that could not be sent is drawn solid and says it is not saved', async () => {
  await openDay(TODAY);
  source.answer = () => Promise.reject(new Error('unreachable'));
  circle(TODAY, 'main').click();
  assert.doesNotMatch(control(`m-${TODAY}-main`).textContent, /Not saved/);
  await settle();
  assert.equal(circle(TODAY, 'main').getAttribute('aria-label'), 'Lentil soup, eaten, not saved');
  assert.match(control(`m-${TODAY}-main`).textContent, /Not saved/);
  keeping();
  store.retry();
  await settle();
  assert.doesNotMatch(control(`m-${TODAY}-main`).textContent, /Not saved/);
});

test('a refused record says why, naming the meal where there is one', async () => {
  const gone = [record(TODAY, 'main'), cake(TODAY)];
  const cases = [
    ['changed', () => store.recordMeal(TODAY, 'main', { portion: 2 }), /Lentil soup was not saved: today’s dinner was changed elsewhere first/],
    ['changed', () => store.clearMeal(TODAY, 'main'), /today’s dinner was changed elsewhere first/],
    ['changed', () => store.removeExtra('cake'), /Cake was not saved: it was changed elsewhere first/],
    ['invalid', () => store.recordMeal(day(-2), 'main'), /that day can no longer be changed/],
    ['not-found', () => store.addExtra(TODAY, { dish: 'rice' }), /that dish is gone/],
  ];
  for (const [code, act, words] of cases) {
    await openDay(TODAY, (s) => { s.eaten = structuredClone(gone); });
    source.answer = () => Promise.reject(refusal(code));
    act();
    await settle();
    assert.match(said(), words);
    mock.timers.tick(5000);
  }
});

test('a device whose date is ahead is told so when its record is refused', async (t) => {
  await openDay(TODAY);
  mock.timers.setTime(Date.parse(day(1)));
  t.after(() => mock.timers.setTime(Date.parse(TODAY) + 12 * 36e5));
  source.answer = () => Promise.reject(refusal('invalid'));
  store.recordMeal(store.today(), 'main');
  await settle();
  assert.match(said(), /Lentil soup was not saved: check this device’s date/);
});

test('a skipped record of a slot with nothing planned is named by its slot', async () => {
  await openDay(TODAY, (s) => { s.eaten = [record(day(-1), 'main', { state: 'skipped', dish: null, name: '', food: null, planned: null })]; });
  location.hash = `day/${day(-1)}`;
  assert.equal(control(`edit:m-${day(-1)}-main`).getAttribute('aria-label'), 'Change Main meal · evening');
});

const pressUndo = () => byId.layer.all((el) => el.names.has('toast-action')).at(-1).click();
const skipped = (date) => record(date, 'main', { state: 'skipped', food: null });

test('behind an unsent change, unticking and Tick all still offer Undo', async () => {
  await openDay(day(-2), (s) => { s.eaten = [skipped(day(-2))]; });
  source.answer = () => Promise.reject(new Error('unreachable'));
  store.addExtra(day(-2), { dish: 'rice' });
  await settle();
  circle(day(-2), 'main').click();
  assert.match(said(), /Not saved.*Undo/);
  pressUndo();
  assert.equal(store.eatenDay(day(-2)).rows[1].record?.state, 'skipped');

  control('rest').click();
  assert.match(said(), /Not saved.*Undo/);
  pressUndo();
  assert.deepEqual(pressed(day(-2)), ['false', 'true']);
  keeping();
  store.retry();
  await settle();
});

test('a mark that is only queued says it is not saved, and keeps its Undo', async () => {
  await openDay(day(-2), (s) => { s.eaten = [skipped(day(-2))]; });
  source.answer = () => Promise.reject(new Error('unreachable'));
  store.addExtra(day(-2), { dish: 'rice' });
  await settle();
  mock.timers.tick(5000);
  const before = said();
  circle(day(-2), 'breakfast').click();
  circle(day(-2), 'breakfast').click();
  assert.equal(said(), before, 'a plain tick stays silent');

  const notSaved = () => {
    assert.match(said(), /Not saved.*Undo/);
    assert.doesNotMatch(said(), /Back to the plan|Cleared|[Tt]icked/);
    pressUndo();
    assert.match(said(), /Not saved/);
    assert.doesNotMatch(said(), /Undo/);
  };
  circle(day(-2), 'main').click();
  notSaved();
  control('rest').click();
  notSaved();
  circle(day(-2), 'main').click();
  circle(day(-2), 'main').click();
  notSaved();
  keeping();
  store.retry();
  await settle();
});

test('tapping a changed record’s circle again and again still leaves it for Undo', async () => {
  for (const taps of [2, 3, 4]) {
    await openDay(TODAY, (s) => { s.eaten = [record(TODAY, 'main', { portion: 2 })]; });
    for (let i = 0; i < taps; i++) circle(TODAY, 'main').click();
    pressUndo();
    assert.equal(store.eatenDay(TODAY).rows[1].record?.portion, 2, `${taps} taps`);
    await settle();
    mock.timers.tick(5000);
  }
});

test('Tick the rest right after unticking a changed record keeps it for Undo', async () => {
  await openDay(day(-2), (s) => { s.eaten = [skipped(day(-2))]; });
  circle(day(-2), 'main').click();
  control('rest').click();
  pressUndo();
  assert.equal(store.eatenDay(day(-2)).rows[1].record?.state, 'skipped');
  assert.equal(store.eatenDay(day(-2)).rows[0].record, null);
  await settle();
});

test('once its Undo has had its time, a tick is an ordinary one again', async () => {
  await openDay(TODAY, (s) => { s.eaten = [skipped(TODAY)]; });
  circle(TODAY, 'main').click();
  mock.timers.tick(5000);
  byId.layer.all((el) => el.names.has('toast')).forEach((el) => el.remove());
  circle(TODAY, 'main').click();
  assert.equal(said(), '');
  await settle();
});

test('unticking where nothing is planned says so, with no word of a plan', async () => {
  await openDay(day(-1), (s) => { s.eaten = [record(day(-1), 'main')]; });
  circle(day(-1), 'main').click();
  assert.match(said(), /Cleared.*Undo/);
  assert.doesNotMatch(said(), /plan/);
  await settle();
});

test('a circle toggled on for a while keeps the changed record for as long as Undo is offered', async () => {
  await openDay(TODAY, (s) => { s.eaten = [record(TODAY, 'main', { portion: 2 })]; });
  for (const wait of [3000, 3000, 0, 0]) {
    circle(TODAY, 'main').click();
    mock.timers.tick(wait);
  }
  pressUndo();
  assert.equal(store.eatenDay(TODAY).rows[1].record?.portion, 2);
  await settle();
});

test('a day over the target marks on its bar where the target falls, and one on it does not', async () => {
  // Two meals of 600: 200 over a target of 1,000, which falls two thirds into the second meal.
  const at = (i) => find(sheet, 'bd-tot')[0].all((el) => el.tag === 'i')[i].style['--at'];
  const track = () => find(find(sheet, 'bd-tot')[0], 'track')[0];
  const open = async (kcal, date) => {
    await openDay(date, (s) => { s.people[0].targets.kcal = kcal; s.eaten = date === TODAY ? [record(TODAY, 'breakfast')] : []; });
  };
  await open(1000, TODAY);
  assert.ok(track().names.has('over'));
  assert.ok(Math.abs(parseFloat(at(1)) - 200 / 3) < 0.01);
  await open(1000, day(1));
  assert.ok(track().names.has('over'), 'a day ahead too');
  await open(1200, TODAY);
  assert.ok(!track().names.has('over'));
});

test('a day with every meal skipped is drawn as an empty outline, not as a day with nothing planned', async () => {
  await openDay(TODAY, (s) => { s.eaten = [skipped(day(-2)), record(day(-2), 'breakfast', { state: 'skipped', food: null })]; });
  const bar = (i) => column(i).all((el) => el.names.has('bd-bar'))[0];
  assert.ok(bar(0).names.has('full'));
  assert.equal(eatenShare(0), '0%');
  // Its planned 1,200 of the 2,000 target.
  assert.equal(column(0).style['--p'], '0.6');
  assert.ok(bar(1).names.has('stub'));
});

const changedElsewhere = /Not saved: it was changed elsewhere first/;

test('an Undo of a record written anew meanwhile says it was changed elsewhere', async () => {
  await openDay(TODAY, (s) => { s.eaten = [record(TODAY, 'main', { portion: 2 })]; });
  circle(TODAY, 'main').click();
  await settle();
  await arrive((s) => { s.eaten = [record(TODAY, 'main', { mark: 'theirs', portion: 0.5 })]; });
  pressUndo();
  assert.match(said(), changedElsewhere);
  assert.equal(store.eatenDay(TODAY).rows[1].record.portion, 0.5);
});

test('an Undo that still brings something back after other taps says nothing of the kind', async () => {
  await openDay(TODAY, (s) => { s.eaten = [record(TODAY, 'main', { portion: 2 })]; });
  for (let i = 0; i < 3; i++) circle(TODAY, 'main').click();
  pressUndo();
  assert.equal(store.eatenDay(TODAY).rows[1].record?.portion, 2);
  assert.doesNotMatch(said(), changedElsewhere);
  await settle();
});
