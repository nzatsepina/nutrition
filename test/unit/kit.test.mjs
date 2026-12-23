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
  replaceChildren(...kids) { this.childNodes = []; this.append(...kids); }
  remove() { if (this.parent) this.parent.childNodes = this.parent.childNodes.filter((k) => k !== this); this.parent = null; }
  get firstChild() { return this.childNodes[0] ?? null; }
  get isConnected() { return this.root || !!this.parent?.isConnected; }
  get isInert() { return this.inert || !!this.parent?.isInert; }
  contains(other) { return other === this || this.childNodes.some((k) => k.contains?.(other)); }
  setAttribute(k, v) { this.attrs[k] = v; }
  addEventListener(type, fn) { this.listeners[type] = fn; }
  getBoundingClientRect() { return { top: 0, right: 0, bottom: 0, left: 0 }; }
  focus() { if (this.isConnected && !this.isInert) document.activeElement = this; }
}

let frames = [];
let kits = 0;

// A fresh page and a fresh kit, with time and frames stepped by hand.
async function start(t) {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const byId = {};
  const body = Object.assign(new El('body'), { root: true });
  globalThis.Node = Node;
  globalThis.holds = { now: 0, total: 0, low: 0 };
  globalThis.document = {
    body,
    activeElement: body,
    documentElement: new El('html'),
    createElement: (tag) => new El(tag),
    createTextNode: () => new El('#text'),
    getElementById: (id) => {
      if (!byId[id]) body.append((byId[id] = new El()));
      return byId[id];
    },
  };
  globalThis.location = { pathname: '/', search: '', hash: '' };
  const write = (state, title, url) => { location.hash = url.includes('#') ? url.slice(url.indexOf('#')) : ''; };
  globalThis.history = { pushState: write, replaceState: write };
  frames = [];
  globalThis.requestAnimationFrame = (fn) => frames.push(fn);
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
  assert.equal(location.hash, '#profile');
  kit.back();
  assert.equal(takesClicks(first.el), false);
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
