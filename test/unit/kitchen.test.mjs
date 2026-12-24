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
  // Rows stand one under another across the groups, and a row's buttons side by side.
  getBoundingClientRect() {
    const row = this.closest('.k-row');
    if (!row?.isConnected) return { top: 0, right: 0, bottom: 0, left: 0 };
    const top = row.closest('.k-list').querySelectorAll('.k-row').indexOf(row) * 72;
    const left = this === row ? 0 : row.querySelectorAll('button').indexOf(this) * 100;
    return { top, bottom: top + 72, left, right: left + 100 };
  }
  matches(selector) {
    if (selector.includes(', ')) return selector.split(', ').some((one) => this.matches(one));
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
// Closed pages stay until their movement ends, so the newest is the one on screen.
const bar = () => $$('.page-bar').at(-1);
const said = () => $$('.toast').at(-1)?.textContent ?? '';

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
const kitchen = await import('../../app/js/kitchen.js');
// As the page's frame does.
store.onNotice(({ message }) => kit.toast(message));

beforeEach((t) => t.mock.timers.enable({ apis: ['setTimeout'] }));
afterEach(() => { kit.back(); $$('.bsheet').forEach((el) => el.remove()); });

async function open(change) {
  const source = fakeSource();
  source.next = snapshot(42, change);
  await store.start(source);
  return { source, page: kitchen.openKitchen().body };
}

const row = (page, id) => $(`[data-id="${id}"]`, page);
const ctl = (page, id, name) => $(`[data-ctl="${name}"]`, row(page, id));
const edit = (page, id) => ctl(page, id, 'name').click();

test('a link to the add form shows it first, then the kitchen behind it', async (t) => {
  const source = fakeSource();
  await store.start(source);
  kitchen.mount();
  location.hash = '#add';
  kit.startRouting();
  assert.ok(field('Name'));
  assert.equal($$('.k-row').length, 0);
  t.mock.timers.tick(500);
  assert.equal($$('.k-row').length, source.next.kitchen.length);
});

test('a step pressed before an item typed in cups is saved goes in cups, and sent again counts once', async () => {
  const { source, page } = await open();
  store.send('kitchen.create', { id: 'k-flour', name: 'Flour', place: 'pantry', useSoon: false, kind: 'count', amount: 2, unit: 'cups' });
  ctl(page, 'k-flour', 'less').click();
  assert.match(row(page, 'k-flour').textContent, /1cup/);
  const held = (amount) => snapshot(++revision, (s) => {
    s.kitchen.push({ ...s.kitchen[2], id: 'k-flour', name: 'Flour', place: 'pantry', amount, unit: 'g', need: null, standing: 'not-in-plan' });
  });
  // Two grams of what is held are not the two cups that were seen.
  source.sends[0].resolve(held(2));
  await settle();
  assert.match(row(page, 'k-flour').textContent, /2g/);
  source.sends[1].reject(Object.assign(new Error('lost'), { kind: 'unreachable' }));
  await settle();
  store.retry();
  await settle();
  const [, step, again] = source.sends.map((s) => s.command);
  assert.deepEqual(step.args, { id: 'k-flour', was: 2, now: 1, unit: 'cups' });
  assert.deepEqual(again, step);
  source.sends[2].resolve(held(167.5));
  await settle();
  assert.match(row(page, 'k-flour').textContent, /167\.5g/);
});

test('a step says what was seen before and after, without the noise of binary fractions', async () => {
  const { source, page } = await open((s) => { s.kitchen[2].amount = 2.3; });
  ctl(page, 'k-peas', 'less').click();
  assert.deepEqual(commands(source), [['kitchen.step', { id: 'k-peas', was: 2.3, now: 1.3, unit: 'kg' }]]);
  assert.match(row(page, 'k-peas').textContent, /1\.3kg/);
});

test('saving an edit sends only what was changed, and the amount the form opened with', async () => {
  const { source, page } = await open();
  edit(page, 'k-beet');
  await arrive(source, (s) => { s.kitchen[1].amount = 7; });
  button('Save').click();
  assert.deepEqual(commands(source), []);
  edit(page, 'k-beet');
  await arrive(source, (s) => { s.kitchen[1].amount = 9; });
  field('Quantity').type('2,5');
  button('Save').click();
  assert.deepEqual(commands(source), [['kitchen.update', { id: 'k-beet', amount: 2.5, was: 7, wasUnit: 'pieces' }]]);
});

test('an amount that moved on keeps the form open, shows the present one and lets it be saved over', async () => {
  const { source, page } = await open();
  edit(page, 'k-beet');
  const form = sheet();
  field('Quantity').type('5');
  button('Save').click();
  source.sends[0].reject(Object.assign(new Error('refused'), { kind: 'refused', code: 'changed', snapshot: snapshot(++revision, (s) => { Object.assign(s.kitchen[1], { amount: 3, unit: 'boxes' }); }) }));
  await settle();
  assert.equal(sheet(), form);
  assert.equal(form.inert, undefined);
  assert.equal(field('Quantity').value, '5');
  assert.match(form.textContent, /Now 3 boxes/);
  button('Save').click();
  assert.deepEqual(commands(source)[1], ['kitchen.update', { id: 'k-beet', amount: 5, was: 3, wasUnit: 'boxes' }]);
  source.sends[1].resolve(snapshot(++revision));
  await settle();
  assert.equal(form.inert, true);
});

test('a new unit goes alone, and a new kind brings its figures', async () => {
  const { source, page } = await open();
  edit(page, 'k-peas');
  field('Unit').type('g');
  button('Save').click();
  edit(page, 'k-apple');
  button('By level').click();
  button('Save').click();
  source.sends[0].resolve(snapshot(43));
  await settle();
  assert.deepEqual(commands(source), [
    ['kitchen.update', { id: 'k-peas', unit: 'g' }],
    ['kitchen.update', { id: 'k-apple', kind: 'level', level: 'some' }],
  ]);
});

test('a quantity that is not a number cannot be saved', async () => {
  const { page } = await open();
  edit(page, 'k-beet');
  for (const text of ['', '-1', 'two']) {
    field('Quantity').type(text);
    assert.equal(button('Save').disabled, true, text);
  }
});

test('a new item is created with the typed quantity', async () => {
  const { source, page } = await open();
  $('[aria-label="Add item"]', page).click();
  field('Name').type('Flour');
  field('Unit').type('kg');
  field('Quantity').type('1.5');
  button('Add').click();
  const [[type, { id, ...args }]] = commands(source);
  assert.match(id, /^[0-9a-f]{32}$/);
  assert.deepEqual([type, args], ['kitchen.create', { name: 'Flour', place: 'fridge', useSoon: false, kind: 'count', amount: 1.5, unit: 'kg' }]);
});

test('setting a level sends the level alone, also without a connection', async () => {
  const { source, page } = await open();
  source.online(false);
  await settle();
  ctl(page, 'k-rice', 'plenty').click();
  assert.deepEqual(commands(source), [['kitchen.update', { id: 'k-rice', level: 'plenty' }]]);
  assert.match(row(page, 'k-rice').textContent, /Plenty.*Not saved|Not saved.*Plenty/);
});

test('tapping the level an item already shows is sent: a tick may have put it there', async () => {
  const { source, page } = await open((s) => { s.kitchen.find((i) => i.id === 'k-rice').level = 'plenty'; });
  const full = ctl(page, 'k-rice', 'plenty');
  assert.notEqual(full.getAttribute('aria-disabled'), 'true');
  full.click();
  assert.deepEqual(commands(source), [['kitchen.update', { id: 'k-rice', level: 'plenty' }]]);
});

test('removing and undoing are both sent, and the item is back at once', async () => {
  const { source, page } = await open();
  edit(page, 'k-beet');
  button('Remove').click();
  assert.ok(!row(page, 'k-beet'));
  $('.toast-action').click();
  assert.ok(row(page, 'k-beet'));
  source.sends[0].resolve(snapshot(43, (s) => { s.kitchen.splice(1, 1); }));
  await settle();
  assert.ok(row(page, 'k-beet'));
  assert.deepEqual(commands(source), [['kitchen.remove', { id: 'k-beet' }], ['kitchen.restore', { id: 'k-beet' }]]);
});

test('a live update leaves unchanged rows alone and focus where it was', async () => {
  const { source, page } = await open();
  const untouched = row(page, 'k-milk');
  ctl(page, 'k-beet', 'more').focus();
  await arrive(source, (s) => { s.kitchen[1].amount = 3; });
  assert.match(row(page, 'k-beet').textContent, /3pieces/);
  assert.ok(row(page, 'k-milk') === untouched);
  assert.equal(untouched.detached, 0);
  assert.ok(document.activeElement === ctl(page, 'k-beet', 'more'));
  const before = writes;
  await arrive(source, (s) => { s.kitchen[1].amount = 3; s.shop[0].name = 'Veal'; });
  assert.equal(writes, before);
});

test('after the sign-in runs out, every action in the kitchen asks for a reload', async () => {
  const { source, page } = await open();
  ctl(page, 'k-peas', 'more').click();
  source.sends[0].reject(Object.assign(new Error('expired'), { kind: 'expired' }));
  await settle();
  const asked = (what, press) => {
    kit.toast('other');
    press();
    assert.match(said(), /Reload the page to sign in again/, what);
  };
  asked('step', () => ctl(page, 'k-beet', 'more').click());
  asked('level', () => ctl(page, 'k-rice', 'plenty').click());
  asked('retry', () => button('Retry', bar()).click());
  asked('not saved', () => ctl(page, 'k-peas', 'unsaved').click());
  asked('add', () => {
    $('[aria-label="Add item"]', page).click();
    field('Name').type('Flour');
    button('Add').click();
  });
  asked('remove', () => { edit(page, 'k-beet'); button('Remove').click(); });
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
  field('Name').type('Flour');
  assert.equal(enter(field('Unit')), true);
  assert.equal(commands(source).length, 1);
});

test('a send that fails during a press leaves the button under it, and both presses count', async () => {
  const { source, page } = await open((s) => { s.kitchen[2].amount = 1; });
  const rowEl = row(page, 'k-peas');
  const more = ctl(page, 'k-peas', 'more');
  const full = ctl(page, 'k-rice', 'seg2');
  more.click();
  full.click();
  const retryAll = () => button('Retry', bar());
  source.sends[0].reject(new Error('not reached'));
  await settle();
  assert.ok(ctl(page, 'k-peas', 'more') === more);
  assert.ok(ctl(page, 'k-rice', 'seg2') === full);
  assert.equal(more.detached + rowEl.detached + full.detached, 0);
  assert.match(rowEl.textContent, /Not saved/);
  const banner = retryAll();
  more.click();
  assert.match(rowEl.textContent, /3kg/);
  assert.ok(retryAll() === banner);
  assert.equal(banner.detached, 0);
});

const failed = (kind, more) => Object.assign(new Error(kind), { kind, ...more });
function addSixPack(page) {
  $('[aria-label="Add item"]', page).click();
  field('Name').type('Water');
  field('Unit').type('6-pack');
  button('Add').click();
  return sheet();
}

test('the add form waits for the answer, and stays with what was typed when refused', async () => {
  const { source, page } = await open();
  const form = addSixPack(page);
  assert.equal($('.bsheet-body', form).inert, true);
  enter(field('Name'));
  button('Add').click();
  assert.equal(source.sends.length, 1);
  source.sends[0].reject(failed('refused', { code: 'invalid', snapshot: snapshot(++revision) }));
  await settle();
  assert.equal(form.inert, undefined);
  assert.equal($('.bsheet-body', form).inert, false);
  assert.deepEqual([field('Name').value, field('Unit').value], ['Water', '6-pack']);
  assert.equal(button('Add').disabled, false);
});

test('the add form closes once the item is saved, or kept to be sent later', async () => {
  for (const answer of [(send) => send.resolve(snapshot(++revision)), (send) => send.reject(new Error('not reached'))]) {
    const { source, page } = await open();
    const form = addSixPack(page);
    assert.equal(form.inert, undefined);
    answer(source.sends[0]);
    await settle();
    assert.equal(form.inert, true);
  }
});

test('the notice sits outside the list, where it cannot move a row', async () => {
  const { source, page } = await open();
  source.online(false);
  await settle();
  assert.ok(button('Retry', bar()));
  assert.equal($$('.k-banner', page).length, 0);
});

// Presses where a button of Peas or Rice was before another change moved the rows.
async function pressAfterMove(t, id, name, change = () => {}) {
  let now = 1000;
  t.mock.method(performance, 'now', () => now);
  const { source, page } = await open((s) => { s.kitchen[2].amount = 1; });
  const list = $('.k-list', page);
  const box = ctl(page, id, name).getBoundingClientRect();
  const at = { clientX: box.left + 1, clientY: box.top + 1 };
  now += 1000;
  await arrive(source, (s) => {
    s.kitchen[2].amount = 1;
    s.kitchen.unshift({ ...s.kitchen.find((i) => i.id === 'k-rice'), id: 'k-new', name: 'Barley', useSoon: true });
    change(s);
  });
  now += 100;
  const under = $$('button', list).find((b) => {
    const { left, top, right, bottom } = b.getBoundingClientRect();
    return at.clientX >= left && at.clientX < right && at.clientY >= top && at.clientY < bottom;
  });
  assert.ok(under !== ctl(page, id, name), 'the new row pushed it down');
  for (const fn of list.listeners.pointerdown) fn({ target: under, ...at });
  for (const fn of list.listeners.click) fn({ detail: 1, target: under, ...at, stopPropagation() {} });
  return commands(source);
}

test('a press just after another change moved the rows goes to the button that stood there', async (t) => {
  const [[type, args], ...more] = await pressAfterMove(t, 'k-peas', 'more');
  assert.deepEqual([type, args.id, more.length], ['kitchen.step', 'k-peas', 0]);
});

test('a press just after the amount or level of the item that stood there changed does nothing', async (t) => {
  assert.deepEqual(await pressAfterMove(t, 'k-peas', 'more', (s) => { s.kitchen.find((i) => i.id === 'k-peas').amount = 5; }), []);
  t.mock.restoreAll();
  kit.back();
  const level = example.kitchen.find((i) => i.kind === 'level');
  assert.deepEqual(await pressAfterMove(t, level.id, 'seg1', (s) => { s.kitchen.find((i) => i.id === level.id).level = level.level === 'none' ? 'plenty' : 'none'; }), []);
});

// A finger's press as the browser delivers it: through the list on the way down, then to the button.
function tap(list, el) {
  let stopped = false;
  for (const fn of list.listeners.pointerdown) fn({ target: el });
  for (const fn of list.listeners.click) fn({ detail: 1, target: el, stopPropagation: () => { stopped = true; } });
  if (!stopped) el.click();
}

test('rows stay where they are under a run of steps while another change waits', async (t) => {
  const { source, page } = await open((s) => { s.kitchen[2].amount = 1; });
  const list = $('.k-list', page);
  const order = () => $$('.k-row', page).map((r) => r.dataset.id);
  const before = order();
  tap(list, ctl(page, 'k-peas', 'more'));
  source.sends[0].resolve(snapshot(++revision, (s) => {
    s.kitchen[2].amount = 2;
    s.kitchen.find((i) => i.id === 'k-milk').amount = 900;
    s.kitchen = s.kitchen.filter((i) => i.id !== 'k-apple');
    s.kitchen.unshift({ ...s.kitchen.find((i) => i.id === 'k-rice'), id: 'k-new', name: 'Barley' });
  }));
  await settle();
  tap(list, ctl(page, 'k-peas', 'more'));
  assert.deepEqual(order(), before);
  assert.match(row(page, 'k-peas').textContent, /3/);
  assert.match(row(page, 'k-milk').textContent, /900/);
  assert.equal(row(page, 'k-apple').classList.contains('gone'), true);
  ctl(page, 'k-apple', 'name').click();
  assert.equal($$('.bsheet').length, 0, 'an item no longer there opens no form');
  t.mock.timers.tick(1500);
  assert.equal(order().includes('k-apple'), false);
  assert.equal(order().includes('k-new'), true);
});

test('the page that holds the kitchen list does not anchor its scroll to a row', async () => {
  const { page } = await open();
  assert.ok($('.k-list', page).closest('.page-scroll'));
  const css = readFileSync(new URL('../../app/css/kitchen.css', import.meta.url), 'utf8');
  assert.match(css, /\.page-scroll:has\(\.k-list\)\s*\{[^}]*overflow-anchor:\s*none/);
});

test('a search or a place filter is drawn at once, whatever was just pressed', async () => {
  const { page } = await open();
  const list = $('.k-list', page);
  const shown = () => $$('.k-row', page).map((r) => r.dataset.id);
  const all = shown();
  tap(list, ctl(page, 'k-peas', 'more'));
  $('.k-input', page).type('rice');
  assert.deepEqual(shown(), ['k-rice']);
  $('.k-input', page).type('');
  assert.deepEqual(shown(), all);
  tap(list, ctl(page, 'k-peas', 'more'));
  button('Pantry', $('.k-filter', page)).click();
  assert.ok(!shown().includes('k-peas'));
});

test('the headline counts the lines still open on the shopping list', async () => {
  const { source, page } = await open((s) => { s.kitchen.forEach((i) => { i.standing = 'enough'; }); });
  const headline = () => $('.k-fig', page).textContent;
  const lines = snapshot().shop.filter((r) => !r.ticked).length;
  assert.equal(headline(), String(lines));
  await arrive(source, (s) => {
    s.kitchen.forEach((i) => { i.standing = 'enough'; });
    s.shop.find((r) => !r.ticked).ticked = true;
  });
  assert.equal(headline(), String(lines - 1));
});

test('a kitchen whose first load failed says so and fills in once a retry works', async () => {
  const source = fakeSource();
  source.load = async () => { throw Object.assign(new Error('lost'), { kind: 'unreachable' }); };
  await store.start(source);
  const page = kitchen.openKitchen().body;
  assert.match(page.textContent, /Kitchen did not load/);
  assert.equal($('.k-skeleton', page), null);
  source.load = async () => source.next;
  button('Try again', page).click();
  await settle();
  assert.doesNotMatch(page.textContent, /did not load/);
  assert.equal($$('.k-row', page).length, source.next.kitchen.length);
});

test('a counted item says its unit in the plural above one', async () => {
  const { source, page } = await open((s) => { Object.assign(s.kitchen[1], { amount: 2, unit: 'bunch' }); });
  assert.match(row(page, 'k-beet').textContent, /2bunches/);
  await arrive(source, (s) => { Object.assign(s.kitchen[1], { amount: 1, unit: 'bunches' }); });
  assert.match(row(page, 'k-beet').textContent, /1bunch(?!es)/);
});

test('a quantity typed with a thousands comma is not read as a decimal', async () => {
  const { source, page } = await open();
  edit(page, 'k-beet');
  field('Quantity').type('1,040');
  button('Save').click();
  assert.equal(commands(source)[0][1].amount, 1040);
});
