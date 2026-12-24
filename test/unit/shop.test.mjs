import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { afterEach, beforeEach, test } from 'node:test';

// A small stand-in for the document: the tree, classes, attributes, events and simple selectors.
class Node {
  constructor() { this.childNodes = []; this.parent = null; this.detached = 0; }
  get children() { return this.childNodes.filter((k) => k instanceof El); }
  get firstChild() { return this.childNodes[0] ?? null; }
  get lastChild() { return this.childNodes.at(-1) ?? null; }
  get isConnected() { return this === document.body || !!this.parent?.isConnected; }
  get textContent() { return this.childNodes.map((k) => k.textContent).join(''); }
  set textContent(text) { this.replaceChildren(new Text(text)); }
  contains(other) { return other === this || this.childNodes.some((k) => k.contains(other)); }
  remove() {
    if (!this.parent) return;
    writes++;
    this.detached++;
    if (this.contains(document.activeElement)) document.activeElement = document.body;
    this.parent.childNodes.splice(this.parent.childNodes.indexOf(this), 1);
    this.parent = null;
  }
  insertBefore(node, ref) {
    node.remove();
    writes++;
    node.parent = this;
    this.childNodes.splice(ref ? this.childNodes.indexOf(ref) : this.childNodes.length, 0, node);
  }
  append(...kids) { for (const k of kids) this.insertBefore(k instanceof Node ? k : new Text(k), null); }
  replaceChildren(...kids) { for (const k of [...this.childNodes]) k.remove(); this.append(...kids); }
}
class Text extends Node {
  constructor(text) { super(); this.text = String(text); }
  get textContent() { return this.text; }
}
class El extends Node {
  constructor(tag) {
    super();
    Object.assign(this, { tag, attrs: {}, dataset: {}, listeners: {}, names: new Set(), value: '', hidden: false, disabled: false });
    this.style = { setProperty() {} };
    this.classList = {
      add: (...n) => n.forEach((x) => this.names.add(x)),
      remove: (...n) => n.forEach((x) => this.names.delete(x)),
      contains: (n) => this.names.has(n),
      toggle: (n, on = !this.names.has(n)) => (on ? this.names.add(n) : this.names.delete(n)),
    };
  }
  set innerHTML(_) {}
  setAttribute(k, v) { writes++; this.attrs[k] = String(v); }
  getAttribute(k) { return this.attrs[k] ?? null; }
  addEventListener(type, fn) { (this.listeners[type] ??= []).push(fn); }
  click() { if (!this.disabled) for (const fn of this.listeners.click ?? []) fn({ target: this }); }
  type(value) { this.value = value; for (const fn of this.listeners.input ?? []) fn({ target: this }); }
  focus() { if (this.isConnected) document.activeElement = this; }
  // Rows stand one under another, and a row's buttons side by side.
  getBoundingClientRect() {
    const row = this.closest('.shop-row');
    if (!row?.parent) return { top: 0, right: 0, bottom: 0, left: 0 };
    const top = row.parent.children.indexOf(row) * 72;
    const left = this === row ? 0 : row.querySelectorAll('button').indexOf(this) * 300;
    return { top, bottom: top + 72, left, right: left + 300 };
  }
  matches(selector) {
    return selector.match(/^[a-z0-9]+|\.[\w-]+|\[[^\]]+\]/g).every((part) => {
      if (part[0] === '.') return this.names.has(part.slice(1));
      if (part[0] !== '[') return this.tag === part;
      const [, key, value] = /^\[([\w-]+)(?:="(.*)")?\]$/.exec(part);
      const held = key.startsWith('data-') ? this.dataset[key.slice(5)] : this.attrs[key];
      return value === undefined ? held !== undefined : held === value;
    });
  }
  closest(selector) { return this.matches(selector) ? this : this.parent?.closest?.(selector) ?? null; }
  querySelectorAll(selector) {
    const parts = selector.match(/(\[[^\]]*\]|[^\s[])+/g);
    const found = [];
    const walk = (node) => {
      for (const k of node.children) {
        let at = k;
        let i = parts.length - 1;
        if (k.matches(parts[i])) {
          for (i--; i >= 0 && (at = at.parent); ) if (at.matches?.(parts[i])) i--;
          if (i < 0) found.push(k);
        }
        walk(k);
      }
    };
    walk(this);
    return found;
  }
  querySelector(selector) { return this.querySelectorAll(selector)[0] ?? null; }
}

let writes = 0; // how often the tree or an attribute was written
const byId = {};
const body = new El('body');
globalThis.Node = Node;
globalThis.document = {
  body,
  activeElement: body,
  documentElement: new El('html'),
  createElement: (tag) => new El(tag),
  createTextNode: (text) => new Text(text),
  getElementById: (id) => {
    if (!byId[id]) body.append((byId[id] = new El('div')));
    return byId[id];
  },
};
body.addEventListener = () => {};
globalThis.document.addEventListener = () => {};
globalThis.window = new EventTarget();
globalThis.location = { pathname: '/', search: '', hash: '' };
const write = (state, title, url = location.hash) => { location.hash = url.includes('#') ? url.slice(url.indexOf('#')) : ''; };
globalThis.history = { pushState: write, replaceState: write, back() {} };
globalThis.addEventListener = () => {};
globalThis.requestAnimationFrame = () => 0;

const example = JSON.parse(readFileSync(new URL('../../internal/planner/testdata/snapshot.json', import.meta.url), 'utf8'));
const snapshot = (revision = example.revision, change) => {
  const s = { ...structuredClone(example), revision };
  change?.(s);
  return s;
};

const store = await import('../../app/js/store.js');
const kit = await import('../../app/js/kit.js');

const settle = () => new Promise((r) => setImmediate(r));
const $ = (selector, root = document.body) => root.querySelector(selector);
const $$ = (selector, root = document.body) => root.querySelectorAll(selector);
const sheet = () => $$('.bsheet').at(-1);
const button = (text, root = sheet()) => $$('button', root).find((b) => b.textContent === text);
const field = (label, root = sheet()) => $(`input[aria-label="${label}"]`, root);
const said = () => $$('.toast').at(-1)?.textContent ?? '';
// Closed pages stay until their movement ends, so the newest is the one on screen.
const notice = () => $$('.shop-banner').at(-1);

// A source the test answers by hand: every send waits until it is told what came back.
function fakeSource() {
  const source = {
    sends: [],
    keeps: false,
    next: snapshot(),
    load: async () => source.next,
    send: (command, patch) => new Promise((resolve, reject) => source.sends.push({ command, patch, resolve, reject })),
    listen(revision, online) {
      source.revision = revision;
      source.online = online;
      return () => {};
    },
  };
  return source;
}
const commands = (source) => source.sends.map(({ command: { type, args } }) => [type, args]);

// A newer snapshot announced and fetched.
let revision = 42;
async function arrive(source, change) {
  source.next = snapshot(++revision, change);
  source.revision(revision);
  await settle();
}
const shop = await import('../../app/js/shop.js');
// As the page's frame does, which listens before the screens are mounted.
store.onNotice(({ message }) => kit.toast(message));
shop.mount();

beforeEach((t) => t.mock.timers.enable({ apis: ['setTimeout'] }));
// A message left on screen would hold the next test's back, the clock that ends it being gone.
afterEach(() => { kit.back(); for (const el of [...$$('.bsheet'), ...$$('.toast')]) el.remove(); });

async function open(change) {
  const source = fakeSource();
  source.next = snapshot(42, change);
  await store.start(source);
  return { source, page: shop.openShop().body };
}

const item = (page, key) => $(`[data-id="${key}"]`, page);
const rowOf = (page, key) => item(page, key).parent;
const keys = (page) => $$('.shop-item', page).map((b) => b.dataset.id);
const options = (page, key) => $(`[data-more="${key}"]`, page).click();

test('a ticked row sinks without being taken out, and keeps its box and focus', async () => {
  const { source, page } = await open((s) => { s.shop[1].ticked = false; });
  const button = item(page, 'r-beef');
  const [row, box] = [rowOf(page, 'r-beef'), $('.shop-box', button)];
  const before = row.detached;
  button.focus();
  button.click();
  assert.equal(keys(page).at(-1), 'r-beef');
  assert.equal(box.classList.contains('shop-box-pop'), true);
  source.sends[0].resolve(snapshot(43, (s) => { s.shop[1].ticked = false; s.shop[0].ticked = true; }));
  await settle();
  assert.ok(rowOf(page, 'r-beef') === row);
  assert.ok($('.shop-box', button) === box);
  assert.equal(row.detached, before);
  assert.ok(document.activeElement === button);
  assert.equal(button.getAttribute('aria-checked'), 'true');
});

test('a change the list does not show draws nothing', async () => {
  const { source } = await open();
  const before = writes;
  await arrive(source, (s) => { s.kitchen[0].amount = 9; });
  assert.equal(writes, before);
});

test('each need names its dish and day, with the date once the weekday alone would mislead', async () => {
  const { page } = await open((s) => { s.shop[1].needs[1].dishName = 'A dish not sent'; });
  assert.deepEqual($$('li', rowOf(page, 'r-carrots').querySelector('.shop-needs')).map((li) => li.textContent), ['PlovThu', 'A dish not sentWed\u00a020']);
});

test('the day labels move on at midnight with no word from the server', async (t) => {
  t.mock.timers.reset();
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: Date.UTC(2030, 2, 13, 23, 59) });
  const { page } = await open();
  const days = () => $$('li b', rowOf(page, 'r-carrots')).map((b) => b.textContent);
  assert.deepEqual(days(), ['Thu', 'Wed\u00a020']);
  t.mock.timers.tick(60000);
  assert.deepEqual(days(), ['Thu', 'Wed']);
});

test('a dish that needs a food more than once is one line, with each of its days once', async () => {
  const need = (date, dishId) => ({ date, dishId, dishName: dishId === 'd-porridge' ? 'Porridge with blueberries and toasted almonds' : 'Plov' });
  const { page } = await open((s) => {
    s.shop[0].needs = [['2030-03-14', 'd-porridge'], ['2030-03-14', 'd-plov'], ['2030-03-14', 'd-porridge'], ['2030-03-15', 'd-porridge'], ['2030-03-16', 'd-porridge'], ['2030-03-18', 'd-porridge'], ['2030-03-19', 'd-porridge']].map(([date, id]) => need(date, id));
  });
  assert.deepEqual($$('li', rowOf(page, 'r-beef').querySelector('.shop-needs')).map((li) => [...li.children].map((c) => c.textContent)), [
    ['Porridge with blueberries and toasted almonds', 'Thu, Fri, Sat, Mon, Tue'],
    ['Plov', 'Thu'],
  ]);
});

test('removing an addition says so at once, before the server answers, and Undo works right away', async () => {
  const { source, page } = await open((s) => { Object.assign(s.shop[0], { added: true, addedAmount: '1 kg', list: 'market' }); });
  options(page, 'r-beef');
  button('Remove').click();
  // Whether the food stays on the list is not known yet, so nothing is claimed about it.
  assert.match(said(), /Addition removed/);
  assert.doesNotMatch(said(), /stays/);
  $$('.toast-action').at(-1).click();
  source.sends[0].resolve(snapshot(++revision));
  await settle();
  assert.deepEqual(commands(source)[1], ['shop.add', { name: 'Beef', amount: '1 kg', list: '' }]);
  $$('.toast').at(-1).remove();
  options(page, 'r-coffee');
  button('Remove').click();
  assert.match(said(), /Coffee removed/);
});

test('an amount may be missing or be only words', async () => {
  const { page } = await open((s) => { Object.assign(s.shop[0], { amount: '', unit: '', buy: '' }); Object.assign(s.shop[2], { amount: 'a pinch', unit: '', buy: 'a pinch' }); });
  assert.equal($('.shop-qty', item(page, 'r-beef')).textContent, '');
  assert.equal($('.shop-qty', item(page, 'r-coffee')).textContent, 'a pinch');
});

test('a row shows the pack to buy, before a tick and after it, and its sheet how much is needed', async () => {
  const { source, page } = await open((s) => { s.shop[3].ticked = false; });
  const shown = () => $('.shop-qty', item(page, 'r-lentils')).textContent;
  assert.equal(shown(), '250 g');
  options(page, 'r-lentils');
  assert.match(sheet().textContent, /Needed240 g/);
  options(page, 'r-beef');
  assert.doesNotMatch(sheet().textContent, /Needed/);
  item(page, 'r-lentils').click();
  assert.deepEqual([shown(), item(page, 'r-lentils').getAttribute('aria-checked')], ['250 g', 'true']);
  source.sends[0].resolve(snapshot(++revision, (s) => { Object.assign(s.shop[3], { ticked: true, amount: '250' }); }));
  await settle();
  assert.equal(shown(), '250 g');
});

test('an added item goes where the server puts it unless a list is chosen', async () => {
  const { source, page } = await open();
  for (const list of [null, 'Top-up']) {
    $('[aria-label="Add item"]', page).click();
    field('Name').type(' Tea ');
    field('Amount').value = '2 boxes';
    if (list) button(list).click();
    button('Add').click();
    source.sends.at(-1).resolve(snapshot(43 + source.sends.length));
    await settle();
  }
  assert.deepEqual(commands(source), [
    ['shop.add', { name: 'Tea', amount: '2 boxes', list: '' }],
    ['shop.add', { name: 'Tea', amount: '2 boxes', list: 'topup' }],
  ]);
});

test('an item added with no list chosen is on screen before the server places it', async () => {
  const { page } = await open();
  $('[aria-label="Add item"]', page).click();
  field('Name').type('Tea');
  button('Add').click();
  assert.ok(item(page, 'new:Tea'));
  options(page, 'new:Tea');
  assert.ok(button('Remove'));
});

test('what was added can be taken off any row, and undoing adds just that again', async () => {
  const { source, page } = await open((s) => { Object.assign(s.shop[0], { amount: '6.5', buy: '6.5 kg', added: true, addedAmount: '5 kg' }); });
  options(page, 'r-lentils');
  assert.ok(!button('Remove'));
  for (const key of ['r-beef', 'r-coffee']) {
    options(page, key);
    button('Remove').click();
    // Coffee was only added, so it leaves the list; the plan keeps Beef on it.
    source.sends.at(-1).resolve(snapshot(++revision, (s) => { s.shop = s.shop.filter((r) => r.row !== 'r-coffee'); }));
    await settle();
    $$('.toast-action').at(-1).click();
    source.sends.at(-1).resolve(snapshot(++revision));
    await settle();
    $$('.toast').at(-1).remove();
  }
  assert.deepEqual(commands(source), [
    ['shop.remove', { row: 'r-beef' }],
    ['shop.add', { name: 'Beef', amount: '5 kg', list: '' }],
    ['shop.remove', { row: 'r-coffee' }],
    ['shop.add', { name: 'Coffee', amount: '1 pack', list: 'delivery' }],
  ]);
});

test('any item can be moved to another list', async () => {
  const { source, page } = await open();
  options(page, 'r-beef');
  button('Delivery').click();
  assert.deepEqual(commands(source), [['shop.move', { row: 'r-beef', list: 'delivery' }]]);
});

test('an untick that comes too late says so', async () => {
  const { source, page } = await open();
  item(page, 'r-carrots').click();
  source.sends[0].reject(Object.assign(new Error('refused'), { kind: 'refused', code: 'too-late', snapshot: snapshot(43) }));
  await settle();
  assert.equal(said(), 'Too late to untick');
});

test('every refused change to the list says why', async () => {
  const cases = [
    ['shop.add', { name: 'Tea', amount: '0', list: '' }, 'invalid', /Tea was not saved: that amount cannot be used/],
    ['shop.tick', { row: 'r-beef', amount: '1 kg' }, 'invalid', /somebody changed how much is needed/],
    ['shop.remove', { row: 'r-beef' }, 'not-removable', /nothing added is left to remove/],
    ['shop.move', { row: 'r-beef', list: 'delivery' }, 'not-found', /it is no longer on the list/],
    ['shop.move', { row: 'r-beef', list: 'delivery' }, 'given-up', /it could not be sent/],
  ];
  const { source } = await open();
  for (const [type, args, code, words] of cases) {
    store.send(type, args, { label: args.name ?? 'Beef' });
    source.sends.at(-1).reject(Object.assign(new Error('refused'), { kind: 'refused', code, snapshot: snapshot(++revision) }));
    await settle();
    assert.match(said(), words, `${type} refused as ${code}`);
  }
});

test('a tick that did not get through is kept, marked, and called saved only once it is', async () => {
  const { source, page } = await open();
  item(page, 'r-beef').click();
  source.sends[0].reject(new Error('not reached'));
  await settle();
  assert.match(rowOf(page, 'r-beef').textContent, /Not saved/);
  button('Retry', notice()).click();
  assert.doesNotMatch(said(), /^\d+ saved/);
  source.sends[1].resolve(snapshot(43, (s) => { s.shop[0].ticked = true; }));
  await settle();
  assert.equal(said(), '1 saved');
  assert.doesNotMatch(rowOf(page, 'r-beef').textContent, /Not saved/);
});

test('a change refused on a retry is not called saved', async () => {
  const { source, page } = await open();
  item(page, 'r-beef').click();
  source.sends[0].reject(new Error('not reached'));
  await settle();
  button('Retry', notice()).click();
  source.sends[1].reject(Object.assign(new Error('refused'), { kind: 'refused', code: 'invalid', snapshot: snapshot(43) }));
  await settle();
  assert.match(said(), /was not saved/);
});

// The sign-in runs out on the first tick.
async function expired() {
  const opened = await open();
  item(opened.page, 'r-beef').click();
  opened.source.sends[0].reject(Object.assign(new Error('expired'), { kind: 'expired' }));
  await settle();
  return opened;
}

test('after the sign-in runs out, every action on the list asks for a reload', async () => {
  const { page } = await expired();
  const asked = (what, press) => {
    kit.toast('other');
    press();
    assert.match(said(), /Reload the page to sign in again/, what);
  };
  asked('tick', () => item(page, 'r-coffee').click());
  asked('retry', () => button('Retry', notice()).click());
  asked('add', () => {
    $('[aria-label="Add item"]', page).click();
    field('Name').type('Tea');
    button('Add').click();
  });
  asked('move', () => { options(page, 'r-beef'); button('Delivery').click(); });
  asked('remove', () => { options(page, 'r-coffee'); button('Remove').click(); });
});

// Whether the key press was kept from going on to whatever has focus once the form is gone.
function enter(el) {
  let kept = false;
  for (const fn of el.listeners.keydown) fn({ key: 'Enter', preventDefault: () => { kept = true; } });
  return kept;
}

test('Enter in the add form adds the item and goes no further', async () => {
  const { source, page } = await open();
  $('[aria-label="Add item"]', page).click();
  field('Name').type('Tea');
  assert.equal(enter(field('Amount')), true);
  assert.equal(commands(source).length, 1);
});

const notSent = (kind, code) => Object.assign(new Error(kind), { kind, code });

test('the add form waits for the answer, and stays with what was typed when refused', async () => {
  const { source, page } = await open();
  $('[aria-label="Add item"]', page).click();
  const form = sheet();
  field('Name').type('Tea');
  field('Amount').value = '2 boxes';
  button('Add').click();
  assert.equal($('.bsheet-body', form).inert, true);
  enter(field('Name'));
  button('Add').click();
  assert.equal(source.sends.length, 1);
  source.sends[0].reject(Object.assign(notSent('refused', 'invalid'), { snapshot: snapshot(43) }));
  await settle();
  assert.equal(form.inert, undefined);
  assert.equal($('.bsheet-body', form).inert, false);
  assert.deepEqual([field('Name').value, field('Amount').value], [' Tea '.trim(), '2 boxes']);
});

test('the add form closes once the item is saved, or kept to be sent later', async () => {
  for (const settleSend of [(send) => send.resolve(snapshot(43)), (send) => send.reject(notSent('unreachable'))]) {
    const { source, page } = await open();
    $('[aria-label="Add item"]', page).click();
    const form = sheet();
    field('Name').type('Tea');
    button('Add').click();
    assert.equal(form.inert, undefined);
    settleSend(source.sends[0]);
    await settle();
    assert.equal(form.inert, true);
  }
});

test('the notice sits outside the list, where it cannot move a row', async () => {
  const { source, page } = await open();
  source.online(false);
  await settle();
  const shown = notice();
  assert.equal(shown.hidden, false);
  assert.equal(page.contains(shown), false);
});

const centre = (el) => {
  const box = el.getBoundingClientRect();
  return { clientX: (box.left + box.right) / 2, clientY: (box.top + box.bottom) / 2 };
};
const down = (list, el, at = centre(el)) => { for (const fn of list.listeners.pointerdown) fn({ target: el, ...at }); };
Object.assign(window, { innerWidth: 390, innerHeight: 844 });
const pointerEvent = (type, more) => window.dispatchEvent(Object.assign(new Event(type), { relatedTarget: null, clientX: -20, clientY: 300 }, more));
// The end of a press, with its click on what is under the finger by then; `detail` is 0 for a key's.
function up(list, el, detail = 1, at = centre(el)) {
  let stopped = false;
  pointerEvent('pointerup');
  for (const fn of list.listeners.click) fn({ detail, target: el, ...at, stopPropagation: () => { stopped = true; } });
  if (!stopped) el.click();
}
// A finger's press as the browser delivers it: through the list on the way down, then to the button.
function tap(list, el) {
  down(list, el);
  up(list, el);
}
const unticked = (s) => { s.shop.forEach((r) => { r.ticked = false; }); };
const checked = (page, key) => item(page, key).getAttribute('aria-checked');
const tickedOnly = (key) => (s) => { s.shop.forEach((r) => { r.ticked = r.row === key; }); };

// Nothing ticked, and rows nobody has seen yet on top.
const pushedDown = (...names) => (s) => {
  unticked(s);
  for (const name of names) s.shop.unshift({ ...s.shop[0], row: `r-${name}`, name });
};

// A list of unticked rows, with the clock in hand.
async function still(t) {
  const clock = { now: 1000 };
  t.mock.method(performance, 'now', () => clock.now);
  const { source, page } = await open(unticked);
  clock.now += 1000;
  const list = $('.shop-list', page);
  const order = keys(page);
  const places = order.map((key) => centre(item(page, key)));
  const dots = order.map((key) => centre($(`[data-more="${key}"]`, page)));
  // Presses whatever is at that place now.
  const pressAt = (place, detail) => {
    const under = $$('button', list).find((b) => {
      const { left, right, top, bottom } = b.getBoundingClientRect();
      return place.clientX >= left && place.clientX < right && place.clientY >= top && place.clientY < bottom;
    });
    down(list, under ?? list, place);
    up(list, under ?? list, detail, place);
  };
  return { clock, source, page, list, order, places, dots, pressAt };
}

test('a press just after rows moved goes to the row that stood there, and a later one to what is under the finger', async (t) => {
  const { clock, source, page, order, places, pressAt } = await still(t);
  await arrive(source, pushedDown('Apricots'));
  clock.now += 100;
  pressAt(places[0]);
  clock.now += 200;
  pressAt(places[0]);
  assert.deepEqual(keys(page).filter((key) => checked(page, key) === 'true'), ['r-Apricots', order[0]]);
});

test('a press just after somebody else ticked the row that stood there does not take their tick back', async (t) => {
  const { clock, source, order, places, dots, page, pressAt } = await still(t);
  await arrive(source, tickedOnly(order[0]));
  clock.now += 3;
  pressAt(places[0]);
  pressAt(dots[0]);
  assert.equal(source.sends.length, 0);
  assert.equal($$('.bsheet').length, 0);
  assert.equal(checked(page, order[0]), 'true');
});

test('a press just after somebody else ticked the row under it, which did not move, does nothing', async (t) => {
  const { clock, source, page, order, places, pressAt } = await still(t);
  const last = order.length - 1;
  await arrive(source, tickedOnly(order[last]));
  clock.now += 100;
  pressAt(places[last]);
  assert.equal(source.sends.length, 0);
  assert.equal(checked(page, order[last]), 'true');
  clock.now += 300;
  pressAt(places[last]);
  assert.deepEqual(commands(source).map(([type]) => type), ['shop.untick']);
});

test("a person's own tick can be taken back at once", async (t) => {
  const { clock, page, order, places, pressAt } = await still(t);
  const last = order.length - 1;
  pressAt(places[last]);
  clock.now += 100;
  pressAt(places[last]);
  assert.equal(checked(page, order[last]), 'false');
});

test("a press just after one's own tick was answered with another amount is taken", async (t) => {
  const { clock, source, order, places, pressAt } = await still(t);
  const last = order.length - 1;
  pressAt(places[last]);
  source.sends[0].resolve(snapshot(++revision, (s) => { s.shop.find((r) => r.row === order[last]).buy = '750 g'; }));
  await settle();
  clock.now += 100;
  pressAt(places[last]);
  assert.deepEqual(commands(source).map(([type]) => type), ['shop.tick', 'shop.tick']);
});

test('a press just after the amount of the row that stood there changed does nothing', async (t) => {
  const { clock, source, places, pressAt } = await still(t);
  await arrive(source, (s) => {
    Object.assign(s.shop[0], { amount: '7', buy: '7' });
    pushedDown('Apricots')(s);
    Object.assign(s.shop[0], { amount: '1', buy: '1' });
  });
  clock.now += 3;
  pressAt(places[0]);
  assert.equal(source.sends.length, 0);
});

test('a tick somebody else made while presses held the rows is not taken back once the rows have moved', async (t) => {
  const { clock, source, page, order, places, pressAt } = await still(t);
  pressAt(places[2]);
  await arrive(source, (s) => { s.shop.forEach((r) => { r.ticked = r.row === order[0] || r.row === order[2]; }); });
  assert.equal(checked(page, order[0]), 'true', 'shown at once, in its place');
  t.mock.timers.tick(1500);
  assert.notEqual(keys(page)[0], order[0]);
  clock.now += 3;
  pressAt(places[0]);
  assert.equal(checked(page, order[0]), 'true');
});

test('after a scroll a press just after rows moved goes to what is under the finger', async (t) => {
  const { clock, source, list, places, pressAt } = await still(t);
  await arrive(source, pushedDown('Apricots'));
  list.getBoundingClientRect = () => ({ top: -72 });
  clock.now += 100;
  pressAt(places[0]);
  assert.deepEqual(commands(source).map(([type, args]) => [type, args.row]), [['shop.tick', 'r-Apricots']]);
});

test('rows that move again after a scroll are remembered as they stood after it', async (t) => {
  const { clock, source, list, places, pressAt } = await still(t);
  await arrive(source, pushedDown('Apricots'));
  list.getBoundingClientRect = () => ({ top: -72 });
  clock.now += 100;
  await arrive(source, pushedDown('Apricots', 'Barley'));
  clock.now += 100;
  pressAt(places[0]);
  assert.deepEqual(commands(source).map(([type, args]) => [type, args.row]), [['shop.tick', 'r-Apricots']]);
});

test('a press just after rows moved that is dragged to another row does nothing, and one that slips a little counts', async (t) => {
  const { clock, source, list, order, places, page } = await still(t);
  await arrive(source, pushedDown('Apricots'));
  clock.now += 100;
  const edge = { ...places[0], clientY: 70 };
  down(list, item(page, 'r-Apricots'), edge);
  up(list, list, 1, places[1]);
  assert.equal(source.sends.length, 0);
  down(list, item(page, 'r-Apricots'), edge);
  up(list, list, 1, { ...edge, clientY: 78 });
  assert.deepEqual(commands(source).map(([type, args]) => [type, args.row]), [['shop.tick', order[0]]]);
});

test('a key press just after rows moved goes to the control that has focus', async (t) => {
  const { clock, source, page, order, pressAt, places } = await still(t);
  await arrive(source, tickedOnly(order[0]));
  clock.now += 100;
  pressAt(places[0], 0);
  assert.equal(checked(page, order[1]), 'true');
});

test('the three dots pressed just after rows moved open the options of the row that stood there', async (t) => {
  const { clock, source, order, dots, pressAt } = await still(t);
  const { name } = store.getState().snapshot.shop.find((r) => r.row === order[0]);
  await arrive(source, pushedDown('Apricots'));
  clock.now += 100;
  pressAt(dots[0]);
  assert.match(sheet().textContent, new RegExp(name));
});

test('a press does nothing where the row that stood there has gone, or none stood', async (t) => {
  const { clock, source, page, order, places, pressAt } = await still(t);
  await arrive(source, (s) => { unticked(s); s.shop.shift(); });
  clock.now += 100;
  pressAt(places[0]);
  t.mock.timers.tick(1500);
  clock.now += 1000;
  await arrive(source, (s) => { s.shop.shift(); pushedDown('Apricots', 'Barley')(s); });
  clock.now += 100;
  pressAt({ ...places[0], clientY: keys(page).length * 72 - 36 });
  assert.equal(source.sends.length, 0);
});

test('a press after two moves in quick succession goes to the row that stood there before both', async (t) => {
  const { clock, source, order, places, pressAt } = await still(t);
  await arrive(source, pushedDown('Apricots'));
  clock.now += 100;
  await arrive(source, pushedDown('Apricots', 'Barley'));
  clock.now += 200;
  pressAt(places[0]);
  assert.deepEqual(commands(source).map(([type, args]) => [type, args.row]), [['shop.tick', order[0]]]);
});

test('a pointer down on any button of a row holds the rows until it is let go, and a moment more', async (t) => {
  const { source, page, list, order } = await still(t);
  for (const button of [item(page, order[1]), $(`[data-more="${order[1]}"]`, page)]) {
    await arrive(source, unticked);
    down(list, button);
    pointerEvent('pointerup');
    t.mock.timers.tick(1450);
    down(list, button);
    await arrive(source, tickedOnly(order[0]));
    pointerEvent('pointerout', { relatedTarget: button });
    pointerEvent('pointermove', { clientX: 5 });
    t.mock.timers.tick(5000);
    assert.deepEqual(keys(page), order);
    pointerEvent('pointerup');
    t.mock.timers.tick(1499);
    assert.deepEqual(keys(page), order);
    t.mock.timers.tick(1);
    assert.equal(keys(page).at(-1), order[0]);
  }
});

test('a pointer that is cancelled, leaves the window or is taken by a menu lets the rows go', async (t) => {
  const { source, page, list, order } = await still(t);
  for (const end of ['pointercancel', 'pointerout', 'pointermove', 'contextmenu', 'blur']) {
    await arrive(source, unticked);
    down(list, item(page, order[1]));
    await arrive(source, tickedOnly(order[0]));
    pointerEvent(end);
    t.mock.timers.tick(1500);
    assert.equal(keys(page).at(-1), order[0], end);
  }
});

test('a press just after the rows have sorted themselves goes to the row that stood there, but takes no tick back', async (t) => {
  const { clock, page, order, places, pressAt } = await still(t);
  pressAt(places[0]);
  t.mock.timers.tick(1500);
  assert.equal(keys(page).at(-1), order[0]);
  clock.now += 100;
  pressAt(places[0]);
  pressAt(places[2]);
  assert.deepEqual(keys(page).filter((key) => checked(page, key) === 'true'), [order[2], order[0]]);
});

test('a finger going down holds the rows before the click comes', async () => {
  const { source, page } = await open(unticked);
  const before = keys(page);
  down($('.shop-list', page), item(page, before[0]));
  await arrive(source, tickedOnly(before[0]));
  assert.deepEqual(keys(page), before);
});

test('rows stay where they are under a run of ticks, and sink once the presses stop', async (t) => {
  const { source, page } = await open(unticked);
  const list = $('.shop-list', page);
  const before = keys(page);
  for (const key of before.slice(0, 3)) {
    tap(list, item(page, key));
    t.mock.timers.tick(1400);
    assert.deepEqual(keys(page), before);
    assert.equal(checked(page, key), 'true', 'the tick shows at once');
  }
  assert.equal(source.sends[0].command.args.row, before[0]);
  t.mock.timers.tick(100);
  assert.deepEqual(keys(page), [...before.slice(3), ...before.slice(0, 3)]);
});

test('another change waits for the presses to stop, while each row shows what it holds now', async (t) => {
  const { source, page } = await open(unticked);
  const list = $('.shop-list', page);
  const [first, second, third] = keys(page);
  const before = keys(page);
  tap(list, item(page, first));
  const change = (s) => {
    unticked(s);
    Object.assign(s.shop.find((r) => r.row === second), { amount: '7', buy: '7' });
    s.shop = s.shop.filter((r) => r.row !== third);
    s.shop.unshift({ ...s.shop[0], row: 'r-new', name: 'Apricots' });
  };
  source.sends[0].resolve(snapshot(++revision, change));
  await settle();
  assert.deepEqual(keys(page), before);
  assert.match(item(page, second).textContent, /7/);
  assert.equal(rowOf(page, third).classList.contains('gone'), true);
  tap(list, item(page, third));
  assert.equal(source.sends.length, 1, 'a row no longer on the list takes no press');
  t.mock.timers.tick(1500);
  assert.equal(keys(page).includes(third), false);
  assert.equal(keys(page).includes('r-new'), true);
});

test('choosing a list is drawn at once, whatever was just pressed', async () => {
  const { page } = await open(unticked);
  const [first] = keys(page);
  tap($('.shop-list', page), item(page, first));
  $('[data-list="market"]', page).click();
  const shown = keys(page);
  assert.equal(shown.at(-1), first, 'the ticked row has sunk');
});

test('a row just added and ticked stays ticked in place when the server names it', async (t) => {
  let now = 1000;
  t.mock.method(performance, 'now', () => now);
  const { source, page } = await open(unticked);
  store.send('shop.add', { name: 'Oat milk', amount: '1 l', list: 'market' });
  now += 1000;
  const list = $('.shop-list', page);
  const made = 'new:Oat milk';
  tap(list, item(page, made));
  source.sends[0].resolve(snapshot(++revision, (s) => {
    unticked(s);
    s.shop.push({ row: 'volume::oat milk', name: 'Oat milk', amount: '1', unit: 'l', buy: '1 l', list: 'market', ticked: false, added: true, addedAmount: '1 l', needs: [] });
  }));
  await settle();
  assert.equal(checked(page, made), 'true');
  assert.equal(rowOf(page, made).classList.contains('gone'), false);
});

// Scroll anchoring would follow the top row on screen as it sinks, and take the list to its end.
test('the page that holds the list does not anchor its scroll to a row', async () => {
  const { page } = await open();
  assert.ok($('.shop-list', page).closest('.page-scroll'));
  const css = readFileSync(new URL('../../app/css/shop.css', import.meta.url), 'utf8');
  assert.match(css, /\.page-scroll:has\(\.shop-list\)\s*\{[^}]*overflow-anchor:\s*none/);
});

test('a bought row offers no Remove', async () => {
  const { page } = await open((s) => { s.shop.find((r) => r.row === 'r-coffee').ticked = true; });
  $('.shop-all', page).click();
  options(page, 'r-coffee');
  assert.ok(sheet().textContent.includes('Coffee'));
  assert.ok(!button('Remove'));
});

test('Remove on a row bought since its options opened only closes them', async () => {
  const { source, page } = await open();
  $('.shop-all', page).click();
  options(page, 'r-coffee');
  const [form, toasts] = [sheet(), $$('.toast').length];
  await arrive(source, (s) => { s.shop.find((r) => r.row === 'r-coffee').ticked = true; });
  button('Remove', form).click();
  assert.equal(source.sends.length, 0);
  assert.equal($$('.toast').length, toasts);
  assert.equal(form.classList.contains('on'), false);
});

test('Remove finds a row the server has named since its options opened', async () => {
  const { source, page } = await open();
  $('.shop-all', page).click();
  store.send('shop.add', { name: 'Oat milk', amount: '1 l', list: 'market' });
  options(page, 'new:Oat milk');
  const form = sheet();
  source.sends[0].resolve(snapshot(++revision, (s) => {
    s.shop.push({ row: 'volume::oat milk', name: 'Oat milk', amount: '1', unit: 'l', buy: '1 l', list: 'market', ticked: true, added: true, addedAmount: null, needs: [] });
  }));
  await settle();
  button('Remove', form).click();
  assert.deepEqual(commands(source).filter(([type]) => type === 'shop.remove'), []);
});

test('a name added while the server does not answer marks the row that holds it, however it is spelt', async () => {
  const { source, page } = await open((s) => { s.shop.find((r) => r.row === 'r-coffee').name = 'Grapes'; });
  $('.shop-all', page).click();
  store.send('shop.add', { name: 'grape', amount: '1 kg', list: '' });
  source.sends[0].reject(new Error('not reached'));
  await settle();
  assert.match(rowOf(page, 'r-coffee').textContent, /Not saved/);
});

test('adding a new name again before it is saved shows the new amount and marks the row', async () => {
  const { source, page } = await open();
  $('.shop-all', page).click();
  store.send('shop.add', { name: 'Tea', amount: '1 box', list: 'market' });
  source.sends[0].reject(new Error('not reached'));
  await settle();
  store.send('shop.add', { name: 'tea', amount: '3 box', list: '' });
  const row = rowOf(page, 'new:Tea');
  assert.equal($('.shop-qty', row).textContent, '3 box');
  assert.match(row.textContent, /Market.*Not saved|Not saved.*Market/);
  assert.equal(keys(page).filter((key) => key.startsWith('new:')).length, 1);
});

test('"All" sorts the list at once, whatever was just pressed', async () => {
  const { page } = await open(unticked);
  $('.shop-all', page).click();
  const [first] = keys(page);
  tap($('.shop-list', page), item(page, first));
  assert.equal(keys(page)[0], first);
  $('.shop-all', page).click();
  assert.equal(keys(page).at(-1), first);
});

test('the progress bar fills from the left by the share that is ticked', async () => {
  const { source, page } = await open(unticked);
  $('.shop-all', page).click();
  const fill = () => $('.shop-summary .track i', page).style.transform;
  assert.equal(fill(), 'translateX(-100%)');
  const count = keys(page).length;
  await arrive(source, (s) => { s.shop.forEach((r, i) => { r.ticked = i === 0; }); });
  assert.equal(fill(), `translateX(${100 / count - 100}%)`);
  await arrive(source, (s) => { s.shop.forEach((r) => { r.ticked = true; }); });
  assert.equal(fill(), 'translateX(0%)');
});

test('offline with nothing to send offers no Retry', async () => {
  const { source } = await open();
  source.online(false);
  await settle();
  assert.equal(notice().hidden, false);
  assert.equal(button('Retry', notice()).hidden, true);
  source.online(true);
});

// Assistive technology may click without a pointer having gone down first.
test('a click with no press of its own is not sent to where an earlier one was', async (t) => {
  const { clock, source, page, list, order, places, pressAt } = await still(t);
  pressAt(places[2]);
  t.mock.timers.tick(1500);
  clock.now += 1000;
  await arrive(source, (s) => { unticked(s); s.shop.reverse(); });
  clock.now += 1000;
  up(list, item(page, order[0]));
  assert.equal(checked(page, order[0]), 'true');
});

test('a shopping list whose first load failed says so and fills in once a retry works', async () => {
  const source = fakeSource();
  source.load = async () => { throw Object.assign(new Error('lost'), { kind: 'unreachable' }); };
  await store.start(source);
  const page = shop.openShop().body;
  assert.match(page.textContent, /Shopping did not load/);
  source.load = async () => source.next;
  $$('button', page).find((b) => b.textContent === 'Try again').click();
  await settle();
  assert.doesNotMatch(page.textContent, /did not load/);
  assert.equal($$('.shop-item', page).length, source.next.shop.length);
});
