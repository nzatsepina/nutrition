import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';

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
  removeAttribute(k) { delete this.attrs[k]; }
  getAttribute(k) { return this.attrs[k] ?? null; }
  addEventListener(type, fn) { (this.listeners[type] ??= []).push(fn); }
  click() { if (!this.disabled) for (const fn of this.listeners.click ?? []) fn({ target: this }); }
  type(value) { this.value = value; for (const fn of this.listeners.input ?? []) fn({ target: this }); }
  focus() { if (this.isConnected) document.activeElement = this; }
  getBoundingClientRect() { return { top: 0, right: 0, bottom: 0, left: 0 }; }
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
const write = (state, title, url) => { location.hash = url?.includes('#') ? url.slice(url.indexOf('#')) : ''; };
globalThis.history = { pushState: write, replaceState: write, back() {} };
globalThis.requestAnimationFrame = () => 0;

globalThis.addEventListener = () => {};
const { run } = await import('../../app/js/boot.js');
const store = await import('../../app/js/store.js');

const example = JSON.parse(readFileSync(new URL('../../internal/planner/testdata/snapshot.json', import.meta.url), 'utf8'));
const settle = () => new Promise((r) => setImmediate(r));

test('a plan with no dishes to choose from says that, not that something was not saved', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const empty = { ...example, days: example.days.map((d) => ({ ...d, meals: [] })) };
  await run({
    keeps: false,
    load: async () => structuredClone(empty),
    send: async () => { throw Object.assign(new Error('refused'), { kind: 'refused', code: 'no-dishes' }); },
    listen: () => () => {},
  });
  const said = [];
  store.onNotice(({ message }) => said.push(message));
  document.body.querySelector('[data-f="plan"]').click();
  await settle();
  assert.equal(said.length, 1, 'the store did not give its general message');
  const showing = document.body.querySelectorAll('.toast').filter((el) => el.classList.contains('on'));
  // The way to the dishes is in the same message.
  assert.deepEqual(showing.map((el) => el.textContent), ['No dishes to plan withDishes']);
});
