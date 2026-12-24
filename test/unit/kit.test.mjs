// The kit's opening and closing, on a small stand-in for the document. That an inert element lets a
// real pointer through is the browser's part, not shown here.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';

// The kit is loaded with its store swapped for one that counts the holds and keeps the real hash
// parsing. Rewriting the import does this on any Node, where loader hooks need a recent one.
const moduleOf = (source) => `data:text/javascript,${encodeURIComponent(source)}`;
const real = new URL('../../app/js/store.js', import.meta.url).href;
const counting = moduleOf(`
  export { parseHash } from '${real}';
  export function hold() { globalThis.holds.now++; globalThis.holds.total++; }
  export function release() { globalThis.holds.now--; globalThis.holds.low = Math.min(globalThis.holds.low, globalThis.holds.now); }
`);
const source = readFileSync(new URL('../../app/js/kit.js', import.meta.url), 'utf8').replace("'./store.js'", JSON.stringify(counting));

class Node {}
class El extends Node {
  constructor(tag = 'div') {
    super();
    Object.assign(this, { tag, childNodes: [], parent: null, root: false, inert: false, attrs: {}, listeners: {} });
    const names = new Set();
    this.classList = {
      add: (...n) => n.forEach((x) => names.add(x)),
      remove: (...n) => n.forEach((x) => names.delete(x)),
      contains: (n) => names.has(n),
      toggle: (n, on = !names.has(n)) => (on ? names.add(n) : names.delete(n)),
    };
    this.style = { setProperty() {} };
    this.dataset = {};
  }
  append(...kids) { for (const k of kids) { k.parent = this; this.childNodes.push(k); } }
  replaceChildren(...kids) {
    for (const k of this.childNodes) k.parent = null;
    this.childNodes = [];
    this.append(...kids);
  }
  remove() { if (this.parent) this.parent.childNodes = this.parent.childNodes.filter((k) => k !== this); this.parent = null; }
  get firstChild() { return this.childNodes[0] ?? null; }
  get isConnected() { return this.root || !!this.parent?.isConnected; }
  get parentNode() { return this.parent; }
  get localName() { return this.tag; }
  querySelectorAll(tag) { return this.childNodes.flatMap((k) => [...(k.tag === tag ? [k] : []), ...k.querySelectorAll(tag)]); }
  get isInert() { return this.inert || !!this.parent?.isInert; }
  contains(other) { return other === this || this.childNodes.some((k) => k.contains?.(other)); }
  setAttribute(k, v) { this.attrs[k] = v; }
  addEventListener(type, fn) { this.listeners[type] = fn; }
  getBoundingClientRect() { return { top: 0, right: 0, bottom: 0, left: 0 }; }
  focus() { if (this.isConnected && !this.isInert) document.activeElement = this; }
}

let frames = [];
let kits = 0;

// The tab's history as a browser keeps it: a step back or forward lands later, telling popstate first
// and then, where the address after # differs, hashchange.
function browser() {
  let entries = [{ hash: '', state: null }];
  let at = 0;
  let heard = {};
  globalThis.addEventListener = (type, fn) => { (heard[type] ??= []).push(fn); };
  const tell = (type) => (heard[type] ?? []).forEach((fn) => fn({ type }));
  const hashOf = (url) => (url.includes('#') ? url.slice(url.indexOf('#')) : '');
  const add = (hash, state) => { entries = [...entries.slice(0, at + 1), { hash, state }]; at++; };
  const arrive = (from) => {
    tell('popstate');
    if (entries[at].hash !== from) setImmediate(tell, 'hashchange');
  };
  const step = (by) => setImmediate(() => {
    if (!entries[at + by]) return;
    const from = entries[at].hash;
    at += by;
    arrive(from);
  });
  globalThis.location = {
    pathname: '/',
    search: '',
    get hash() { return entries[at].hash; },
    set hash(value) {
      const from = entries[at].hash;
      add(value.startsWith('#') ? value : `#${value}`, null);
      setImmediate(arrive, from);
    },
    replace(value) { entries[at].hash = value; },
  };
  globalThis.history = {
    get state() { return entries[at].state; },
    get at() { return at; },
    pushState: (state, title, url) => add(hashOf(url), state),
    replaceState: (state, title, url) => { entries[at] = { hash: url === undefined ? entries[at].hash : hashOf(url), state }; },
    back: () => step(-1),
    forward: () => step(1),
  };
  // A reload keeps the history and loses what the old page listened for.
  return () => { heard = {}; };
}
let unload;
const arrived = async () => { for (let i = 0; i < 6; i++) await new Promise((r) => setImmediate(r)); };
const where = () => [history.at, location.hash];

// A fresh page and a fresh kit, with time and frames stepped by hand.
async function start(t, address = '', { reload = false } = {}) {
  if (!reload) t.mock.timers.enable({ apis: ['setTimeout'] });
  const byId = {};
  const body = Object.assign(new El('body'), { root: true });
  globalThis.Node = Node;
  globalThis.holds = { now: 0, total: 0, low: 0 };
  globalThis.document = {
    body,
    activeElement: body,
    documentElement: new El('html'),
    createElement: (tag) => new El(tag),
    createTextNode: (text) => Object.assign(new El('#text'), { text }),
    getElementById: (id) => {
      if (!byId[id]) body.append((byId[id] = new El()));
      return byId[id];
    },
  };
  if (reload) unload();
  else unload = browser();
  frames = [];
  globalThis.requestAnimationFrame = (fn) => frames.push(fn);
  if (address) location.replace(address);
  const kit = await import(moduleOf(`${source}\n// ${++kits}`));
  const opener = new El('button');
  kit.shell.app.append(opener);
  opener.focus();
  return { kit, opener };
}

const paint = () => { for (let i = 0; i < 3; i++) frames.splice(0).forEach((fn) => fn()); };
const pass = async (t, ms) => { t.mock.timers.tick(ms); await Promise.resolve(); };
const takesClicks = (el) => el.isConnected && !el.isInert;

test('a closing page stops taking clicks at once and what is under it takes them', async (t) => {
  const { kit, opener } = await start(t);
  const page = kit.push({ title: 'Shopping', route: 'shop' });
  paint();
  await pass(t, 600);
  page.close();
  assert.equal(takesClicks(page.el), false);
  assert.equal(takesClicks(opener), true);
  assert.equal(kit.shell.pages.style.pointerEvents, '', 'the box the pages sit in still covers the screen');
});

test('a closing sheet and its scrim stop taking clicks at once', async (t) => {
  const { kit } = await start(t);
  const sheet = kit.openSheet({ title: 'Add' });
  const parts = [...kit.shell.layer.childNodes];
  paint();
  sheet.close();
  assert.deepEqual(parts.map(takesClicks), [false, false]);
});

test('a closing menu and its backdrop stop taking clicks at once', async (t) => {
  const { kit, opener } = await start(t);
  const menu = kit.popover(opener, [{ label: 'Settings' }]);
  const parts = [...kit.shell.layer.childNodes];
  menu.close();
  assert.deepEqual(parts.map(takesClicks), [false, false]);
});

test('focus goes back to what opened a page, a sheet or a menu as it starts to close', async (t) => {
  const { kit, opener } = await start(t);
  for (const open of [() => kit.push({ title: 'Kitchen' }), () => kit.openSheet({ title: 'Add' }), () => kit.popover(opener, [{ label: 'Settings' }])]) {
    opener.focus();
    const thing = open();
    paint();
    const inside = new El('button');
    thing.el.append(inside);
    inside.focus();
    thing.close();
    assert.equal(document.activeElement, opener);
    await pass(t, 600);
  }
});

test('one press closes one page, also while another is still closing', async (t) => {
  const { kit } = await start(t);
  const first = kit.push({ title: 'Profile', route: 'profile' });
  const second = kit.push({ title: 'Time zone', route: 'zone' });
  paint();
  second.close();
  second.close();
  assert.equal(takesClicks(first.el), true);
  await arrived();
  assert.equal(location.hash, '#profile');
  kit.back();
  assert.equal(takesClicks(first.el), false);
  await arrived();
  assert.equal(location.hash, '');
});

test('a page is built in one frame and moves in a later one', async (t) => {
  const { kit } = await start(t);
  const page = kit.push({ title: 'Kitchen' });
  assert.equal(page.el.classList.contains('enter'), true);
  paint();
  assert.equal(page.el.classList.contains('enter'), false);
});

test('updates are held exactly while a page or sheet moves', async (t) => {
  const { kit } = await start(t);
  for (const open of [() => kit.push({ title: 'Kitchen' }), () => kit.openSheet({ title: 'Add' })]) {
    const thing = open();
    paint();
    assert.equal(holds.now, 1, 'not held while opening');
    await pass(t, 600);
    assert.equal(holds.now, 0, 'still held after opening');
    thing.close();
    assert.equal(holds.now, 1, 'not held while closing');
    await pass(t, 600);
    assert.equal(holds.now, 0, 'still held after closing');
  }
});

test('an interrupted movement leaves no hold behind and releases none twice', async (t) => {
  const { kit } = await start(t);
  for (const open of [() => kit.push({ title: 'Kitchen' }), () => kit.openSheet({ title: 'Add' })]) {
    // Closed before it ever moved.
    open().close();
    paint();
    // Closed half way in, with the next one opened on the way out.
    const thing = open();
    paint();
    await pass(t, 100);
    thing.close();
    const next = open();
    paint();
    await pass(t, 100);
    next.close();
    await pass(t, 600);
    assert.equal(holds.now, 0);
  }
  assert.equal(holds.low, 0);
  assert.ok(holds.total > 0, 'nothing was ever held');
});

// The kit with routes that open pages by name, started as the app starts it.
async function routed(t, address) {
  const { kit, opener } = await start(t, address);
  const opened = {};
  for (const name of ['shop', 'dishes', 'dish', 'dish-new', 'profile']) {
    kit.register(name, (args) => {
      const route = [name, ...args].join('/');
      opened[route] = kit.push({ title: name, route });
    });
  }
  kit.startRouting();
  await arrived();
  const showing = () => kit.shell.pages.childNodes.filter((el) => !el.classList.contains('leave')).map((el) => el.attrs['aria-label']);
  const go = async (route) => { location.hash = route; await arrived(); paint(); };
  return { kit, opener, opened, showing, go };
}

test('closing with the button on screen leaves nothing for Back to step through, and Forward reopens', async (t) => {
  const { opened, showing, go } = await routed(t);
  await go('dishes');
  await go('dish/a');
  opened['dish/a'].close();
  await arrived();
  assert.deepEqual(where(), [1, '#dishes']);
  assert.deepEqual(showing(), ['dishes']);
  history.forward();
  await arrived();
  assert.deepEqual(showing(), ['dishes', 'dish']);
});

test('Back closes exactly one page, one press at a time', async (t) => {
  const { showing, go } = await routed(t);
  await go('dishes');
  await go('dish/a');
  history.back();
  await arrived();
  assert.deepEqual([showing(), where()], [['dishes'], [1, '#dishes']]);
  history.back();
  await arrived();
  assert.deepEqual([showing(), where()], [[], [0, '']]);
});

test('closing two at once steps back past both and reopens neither', async (t) => {
  const { kit, opened, showing, go } = await routed(t);
  await go('dishes');
  await go('dish/a');
  await go('dish-new');
  opened['dish-new'].close();
  kit.back();
  await arrived();
  assert.deepEqual([showing(), where()], [['dishes'], [1, '#dishes']]);
});

test('what is opened in place of something closing takes over its step in history', async (t) => {
  const { kit, opener, opened, showing, go } = await routed(t);
  kit.popover(opener, [{ label: 'Profile' }], { route: 'menu' }).close();
  kit.open('profile');
  await arrived();
  assert.deepEqual([showing(), where()], [['profile'], [1, '#profile']]);
  await go('dish-new');
  opened['dish-new'].close();
  kit.open('dish/b');
  await arrived();
  assert.deepEqual([showing(), where()], [['profile', 'dish'], [2, '#dish/b']]);
});

for (const [how, close] of [['Back', () => history.back()], ['its button', (page) => page.close()]]) {
  test(`a page opened by its address closes to the home screen by ${how}`, async (t) => {
    const { opened, showing } = await routed(t, '#shop');
    assert.deepEqual(showing(), ['shop']);
    close(opened.shop);
    await arrived();
    assert.deepEqual([showing(), where()], [[], [0, '']]);
  });
}

test('Back to a day of the week closes the page over it, and closing leaves the day chosen', async (t) => {
  const { opened, showing, go } = await routed(t);
  await go('day/2');
  await go('dish/a');
  history.back();
  await arrived();
  assert.deepEqual([showing(), where()], [[], [1, '#day/2']]);
  await go('dish/b');
  opened['dish/b'].close();
  await arrived();
  assert.deepEqual([showing(), where()], [[], [1, '#day/2']]);
});

test('Forward onto a sheet that nothing can reopen steps straight back', async (t) => {
  const { kit, showing, go } = await routed(t);
  await go('shop');
  kit.openSheet({ title: 'Item', route: 'shop-row' }).close();
  await arrived();
  history.forward();
  await arrived();
  assert.deepEqual([showing(), where()], [['shop'], [1, '#shop']]);
});

// A window as wide as a laptop's, where pages stand beside the header, and that can be made narrow.
function besidePages(t) {
  const query = { matches: true, addEventListener: (type, fn) => { query.changed = fn; } };
  globalThis.matchMedia = () => query;
  t.after(() => { delete globalThis.matchMedia; });
  return (matches) => { query.matches = matches; query.changed(); };
}

test('beside the header a page covers only the overview, and covers both once the window is narrow', async (t) => {
  const resize = besidePages(t);
  const { kit } = await start(t);
  const covered = () => [kit.shell.app.inert, kit.shell.sheet.inert];
  const page = kit.push({ title: 'Shopping' });
  assert.deepEqual(covered(), [false, true]);
  resize(false);
  assert.equal(covered()[0], true);
  resize(true);
  assert.deepEqual(covered(), [false, true]);
  page.close();
  assert.deepEqual(covered(), [false, false]);
});

test('a sheet over a page keeps the header beside it out of reach until it closes', async (t) => {
  besidePages(t);
  const { kit } = await start(t);
  kit.push({ title: 'Shopping' });
  const sheet = kit.openSheet({ title: 'Add' });
  assert.equal(kit.shell.app.inert, true);
  sheet.close();
  assert.equal(kit.shell.app.inert, false);
});

test('a page opened once is gone back to where it is open already', async (t) => {
  const { kit, showing, go } = await routed(t);
  await go('shop');
  await go('profile');
  await go('dishes');
  kit.openOnce('profile');
  await arrived();
  assert.deepEqual([showing(), where()], [['shop', 'profile'], [2, '#profile']]);
});

test('leaving every page steps back past them all before what follows', async (t) => {
  const { kit, showing, go } = await routed(t);
  await go('day/2');
  await go('dishes');
  await go('dish/a');
  let left;
  kit.leavePages(() => { left = where(); });
  assert.deepEqual(showing(), []);
  await arrived();
  assert.deepEqual(left, [1, '#day/2']);
});

test('what follows leaving waits for a step back already on its way', async (t) => {
  const { kit, opened, go } = await routed(t);
  await go('shop');
  opened.shop.close();
  await Promise.resolve();
  let left;
  kit.leavePages(() => { left = where(); });
  await arrived();
  assert.deepEqual(left, [0, '']);
});

test('a page that is done while another covers it is gone when that one closes', async (t) => {
  const { kit, opened, showing, go } = await routed(t);
  await go('dishes');
  await go('dish-new');
  await go('profile');
  opened['dish-new'].close();
  assert.deepEqual(showing(), ['dishes', 'dish-new', 'profile']);
  kit.back();
  await arrived();
  assert.deepEqual([showing(), where()], [['dishes'], [1, '#dishes']]);
});

// A list as a screen draws it: every row's controls carry the same name, the row says which row it is.
function listed(kit) {
  const list = new El();
  kit.shell.sheet.append(list);
  const draw = () => {
    list.replaceChildren(...['oats', 'rice'].map((id) => {
      const row = new El();
      row.dataset.id = id;
      const name = new El('button');
      name.dataset.ctl = 'name';
      row.append(name);
      return row;
    }));
    return list.childNodes.map((row) => row.childNodes[0]);
  };
  return draw;
}

test('focus goes back to the control that opened a form, also when it has been drawn again', async (t) => {
  const { kit } = await start(t);
  kit.shell.app.append(kit.shell.sheet);
  const draw = listed(kit);
  for (const open of [() => kit.push({ title: 'Edit' }), () => kit.openSheet({ title: 'Edit' })]) {
    draw()[1].focus();
    const thing = open();
    paint();
    document.activeElement = document.body;
    const [, rice] = draw();
    thing.close();
    assert.equal(document.activeElement, rice);
    await pass(t, 600);
  }
});

// The kit with screens as the app has them, on a fresh page or on the same history after a reload.
async function app(t, { address = '', reload = false } = {}) {
  const { kit, opener } = await start(t, address, { reload });
  const route = (name, args) => [name, ...args].join('/');
  // These two add only their own page, as a dish and its edit form do.
  for (const name of ['shop', 'dishes', 'dish', 'dish-edit']) {
    kit.register(name, (args) => kit.push({ title: route(name, args), route: route(name, args) }));
  }
  kit.register('kitchen', () => { if (kit.topRoute() !== 'kitchen') kit.push({ title: 'kitchen', route: 'kitchen' }); });
  kit.register('add', () => { kit.open('kitchen'); kit.openSheet({ title: 'add', route: 'add' }); });
  kit.stepOnly('shop-row');
  kit.startRouting();
  await arrived();
  const showing = () => [
    ...kit.shell.pages.childNodes.filter((el) => !el.classList.contains('leave')).map((el) => el.attrs['aria-label']),
    ...kit.shell.layer.childNodes.filter((el) => el.attrs.role === 'dialog' && !el.inert).map(() => 'sheet'),
  ];
  const go = async (to) => { location.hash = to; await arrived(); paint(); };
  const back = async () => { history.back(); await arrived(); };
  const forward = async () => { history.forward(); await arrived(); };
  return { kit, opener, showing, go, back, forward };
}

test('after a reload with a sheet open, Back closes it once and then leaves the page under it', async (t) => {
  const before = await app(t);
  await before.go('add');
  const steps = where();
  const { showing, back } = await app(t, { reload: true });
  assert.deepEqual([showing(), where()], [['kitchen', 'sheet'], steps]);
  await back();
  assert.deepEqual(showing(), ['kitchen']);
  await back();
  assert.deepEqual(showing(), []);
});

test('after a reload in a form, Back returns to the page it was opened from, which is under it', async (t) => {
  const before = await app(t);
  await before.go('dishes');
  await before.go('dish/a');
  await before.go('dish-edit/a');
  const { showing, back } = await app(t, { reload: true });
  assert.deepEqual(showing(), ['dishes', 'dish/a', 'dish-edit/a']);
  await back();
  assert.deepEqual(showing(), ['dishes', 'dish/a']);
  await back();
  assert.deepEqual(showing(), ['dishes']);
});

test('a reload with a sheet that nothing can reopen lands on the page it was over', async (t) => {
  const before = await app(t);
  await before.go('shop');
  before.kit.openSheet({ title: 'Item', route: 'shop-row' });
  const { showing, back } = await app(t, { reload: true });
  assert.deepEqual([showing(), where()], [['shop'], [1, '#shop']]);
  await back();
  assert.deepEqual([showing(), where()], [[], [0, '']]);
});

test('Forward onto a closed sheet after a reload leaves its page open', async (t) => {
  const before = await app(t);
  await before.go('shop');
  before.kit.openSheet({ title: 'Item', route: 'shop-row' }).close();
  await arrived();
  const { showing, forward } = await app(t, { reload: true });
  await forward();
  assert.deepEqual([showing(), where()], [['shop'], [1, '#shop']]);
});

test('the address of a sheet that nothing can reopen opens the home screen and stays there', async (t) => {
  const { showing } = await app(t, { address: '#shop-row' });
  assert.deepEqual([showing(), where()], [[], [0, '']]);
});

test('a held Enter presses nothing again until it is let go, and still breaks lines in a text', async (t) => {
  const capturing = [];
  const listen = () => {
    const add = globalThis.addEventListener;
    globalThis.addEventListener = (type, fn, capture) => { if (capture) capturing.push(fn); else add(type, fn); };
  };
  const { kit } = await start(t);
  listen();
  kit.startRouting();
  const swallowed = (key, repeat, localName = 'button') => {
    let kept = false;
    for (const fn of capturing) fn({ key, repeat, target: { localName }, preventDefault: () => { kept = true; }, stopPropagation() {} });
    return kept;
  };
  assert.deepEqual(
    [swallowed('Enter', false), swallowed('Enter', true), swallowed('Enter', true, 'input'), swallowed('Enter', true, 'textarea'), swallowed('a', true, 'input')],
    [false, true, true, false, false],
  );
});

test('a link to a sheet leaves one step for it and one for its page', async (t) => {
  const { showing, go, back } = await app(t);
  await go('add');
  await back();
  assert.deepEqual(showing(), ['kitchen']);
  await back();
  assert.deepEqual([showing(), where()], [[], [0, '']]);
});

// What each message on screen says, a leaving one aside.
const messages = (kit) => {
  const text = (el) => el.text ?? el.childNodes.map(text).join('');
  return kit.shell.layer.childNodes.flatMap((box) => box.childNodes).filter((el) => !el.inert).map(text);
};
const buttonOf = (kit) => kit.shell.layer.querySelectorAll('button').at(-1);

test('a message with a button keeps its place for its full time, and what came meanwhile follows', async (t) => {
  const { kit } = await start(t);
  kit.toast('Rice removed', { action: { label: 'Undo' } });
  kit.toast('Plan updated', { action: { label: 'Got it' }, news: true });
  kit.toast('Not saved');
  kit.toast('Friday’s dinner was not saved');
  await pass(t, 4999);
  assert.deepEqual(messages(kit), ['Rice removedUndo']);
  await pass(t, 1);
  assert.deepEqual(messages(kit), ['Plan updatedGot it']);
  await pass(t, 5000);
  // Of those without a button only the last is kept, as on screen.
  assert.deepEqual(messages(kit), ['Friday’s dinner was not saved']);
  kit.toast('Saved');
  assert.deepEqual(messages(kit), ['Saved']);
});

test('a message with a button is not replaced by the same words without it', async (t) => {
  const { kit } = await start(t);
  kit.toast('Not saved', { action: { label: 'Undo' } });
  kit.toast('Not saved');
  assert.deepEqual(messages(kit), ['Not savedUndo']);
  await pass(t, 5000);
  assert.deepEqual(messages(kit), ['Not saved']);
});

test('what a press on a message\'s button says is shown at once, ahead of what waited', async (t) => {
  const { kit } = await start(t);
  kit.toast('Not saved', { action: { label: 'Retry', onclick: () => kit.toast('Still offline') } });
  kit.toast('Plan updated', { action: { label: 'Got it' }, news: true });
  buttonOf(kit).listeners.click();
  assert.deepEqual(messages(kit), ['Still offline']);
  await pass(t, 5000);
  assert.deepEqual(messages(kit), ['Plan updatedGot it']);
});

test('one that only confirms is dropped rather than said late behind an Undo, and an error is not', async (t) => {
  const { kit } = await start(t);
  kit.toast('Rice removed', { action: { label: 'Undo' } });
  kit.toast('Changed', { passing: true });
  await pass(t, 5000);
  assert.deepEqual(messages(kit), []);
  kit.toast('Leeks removed', { action: { label: 'Undo' } });
  kit.toast('Not saved');
  kit.toast('Added', { passing: true });
  await pass(t, 5000);
  assert.deepEqual(messages(kit), ['Not saved']);
});

test('a message with a button gives way to a newer one the person asked for', async (t) => {
  const { kit } = await start(t);
  kit.toast('Rice removed', { action: { label: 'Undo' } });
  kit.toast('Leeks removed', { action: { label: 'Undo' } });
  assert.deepEqual(messages(kit), ['Leeks removedUndo']);
});

test('a refusal keeps its place for its full time, and gives way only to another refusal or an offer asked for', async (t) => {
  const { kit } = await start(t);
  kit.toast('Not saved', { refusal: true });
  kit.toast('Fish pie was not saved: somebody changed it first', { refusal: true });
  kit.toast('Saved');
  kit.toast('Plan updated', { action: { label: 'Got it' }, news: true });
  assert.deepEqual(messages(kit), ['Fish pie was not saved: somebody changed it first']);
  await pass(t, 5000);
  assert.deepEqual(messages(kit), ['Plan updatedGot it']);
  buttonOf(kit).listeners.click();
  kit.toast('Rice was not saved', { refusal: true });
  kit.toast('Rice removed', { action: { label: 'Undo' } });
  assert.deepEqual(messages(kit), ['Rice removedUndo']);
});

test('a refusal waiting behind a button is not dropped for a later plain message', async (t) => {
  const { kit } = await start(t);
  kit.toast('Rice removed', { action: { label: 'Undo' } });
  kit.toast('Fish pie was not saved', { refusal: true });
  kit.toast('Saved');
  await pass(t, 5000);
  assert.deepEqual(messages(kit), ['Fish pie was not saved']);
  await pass(t, 5000);
  assert.deepEqual(messages(kit), ['Saved']);
});
