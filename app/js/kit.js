// Shared building blocks for every screen.
//
// Contract
//   h('div.row#id', { class, style: {...}, dataset: {...}, onclick, ... }, ...children)
//   icon(name, size?)              inline svg; names are listed in `icons` below
//   avatar(person, { size, ring }) person = { name, hue?, photo? }
//   segmented({ options, value, onchange, tone })   tone 'on-hero' for the header
//   push({ title, body, route, right, onClose, label })    slides a page in (label: back button text); returns { el, body, close }
//   back()                         closes the top page
//   leavePages(then)               closes every page, then calls `then` with the address back at home's
//   topRoute()                     the route of the top page, '' with none
//   open(route)                    opens what 'name/a/b' names, in place of anything closing now
//   openOnce(route)                the same, or goes back to that page where it is open already
//   openSheet({ title, body, route, onClose })      bottom sheet; returns { el, body, close }
//   popover(anchor, items, { route })               items: { label, icon, onclick } or { divider: true }
//   toast(message, { action: { label, onclick }, duration, news, refusal, passing })
//   register(name, fn)             hash route '#name/a/b' calls fn(['a', 'b'])
//   stepOnly(route)                a sheet's route that only its own screen can open
//   setHero({ title, sub, figure, unit })           header text; the slim bar follows it
//   shell                          { hero: { el, extra, account }, sheet, app } containers to fill
//   setTheme('auto' | 'light' | 'dark')
// A route given to push/openSheet/popover is written to the hash while it is open.
// The hash is read and written through store.js's parseHash, so a state flag in any of
// its forms ('#offline', '#state=offline', '#day/2?state=offline') is kept, once, as
// '#route?state=flag'.

import { parseHash, hold, release } from './store.js';

const $ = (id) => document.getElementById(id);

export const shell = {
  root: $('shell'),
  app: $('app'),
  hero: { el: $('hero'), title: $('hero-title'), sub: $('hero-sub'), figure: $('hero-fig'), unit: $('hero-unit'), extra: $('hero-extra'), account: $('hero-account') },
  sheet: $('sheet'),
  pages: $('pages'),
  layer: $('layer'),
  slim: { title: $('slim-title'), fig: $('slim-fig') },
};

/* ---------- element helper ---------- */

const isProps = (p) => p && typeof p === 'object' && !Array.isArray(p) && !(p instanceof Node);

export function h(tag, props, ...kids) {
  const m = /^([a-z][a-z0-9]*)?((?:[.#][\w-]+)*)$/i.exec(tag);
  if (!m) throw new Error(`bad tag: ${tag}`);
  const el = document.createElement(m[1] || 'div');
  for (const [, kind, name] of m[2].matchAll(/([.#])([\w-]+)/g)) {
    if (kind === '#') el.id = name; else el.classList.add(name);
  }
  if (isProps(props)) {
    for (const [k, v] of Object.entries(props)) {
      if (v == null) continue;
      if (k.startsWith('aria-')) { el.setAttribute(k, String(v)); continue; }
      if (v === false) continue;
      if (k === 'class' || k === 'className') el.classList.add(...String(v).split(/\s+/).filter(Boolean));
      else if (k === 'style' && typeof v === 'object') {
        for (const [p, val] of Object.entries(v)) {
          if (p.startsWith('--')) el.style.setProperty(p, val); else el.style[p] = val;
        }
      } else if (k === 'dataset') Object.assign(el.dataset, v);
      else if (k.startsWith('on') && typeof v === 'function') el.addEventListener(k.slice(2), v);
      else if (k === 'value' || k === 'checked' || k === 'disabled') el[k] = v;
      else el.setAttribute(k, v === true ? '' : v);
    }
  } else if (props !== undefined && props !== null) kids.unshift(props);
  append(el, kids);
  return el;
}

function append(el, kids) {
  for (const k of kids.flat(Infinity)) {
    if (k == null || k === false) continue;
    el.append(k instanceof Node ? k : document.createTextNode(String(k)));
  }
}

const fill = (el, content) => { el.replaceChildren(); if (content != null) append(el, [content]); };

/* ---------- icons ---------- */

const circle = (x, y, r) => `<circle cx="${x}" cy="${y}" r="${r}"/>`;
const rect = (x, y, w, hh, r) => `<rect x="${x}" y="${y}" width="${w}" height="${hh}" rx="${r}"/>`;
const path = (d) => `<path d="${d}"/>`;

export const icons = {
  back: path('M15 5l-7 7 7 7'),
  forward: path('M9 5l7 7-7 7'),
  down: path('M6 9l6 6 6-6'),
  close: path('M6 6l12 12M18 6L6 18'),
  check: path('M5 12.5l4.5 4.5L19 7.5'),
  plus: path('M12 5v14M5 12h14'),
  minus: path('M5 12h14'),
  search: circle(11, 11, 6.5) + path('M16 16l4.5 4.5'),
  cart: path('M3 4h2.5l2 11h10l2-8H7') + circle(9, 19.5, 1.3) + circle(17, 19.5, 1.3),
  fridge: rect(6, 3, 12, 18, 3) + path('M6 10h12M9 6v1.5M9 13v2.5'),
  person: circle(12, 8, 3.5) + path('M5 20c0-3.8 3-6 7-6s7 2.2 7 6'),
  people: circle(9, 9, 3) + path('M3.5 19c0-3 2.5-5 5.5-5s5.5 2 5.5 5') + circle(17, 8, 2.3) + path('M16.5 13.3c2.7 0 4.5 1.7 4.5 4.2'),
  sliders: path('M4 8h9M17 8h3M4 16h3M11 16h9') + circle(15, 8, 2) + circle(9, 16, 2),
  target: circle(12, 12, 8) + circle(12, 12, 3.5),
  heart: path('M12 20s-7.5-4.6-7.5-10A4.2 4.2 0 0 1 12 7.6 4.2 4.2 0 0 1 19.5 10c0 5.4-7.5 10-7.5 10z'),
  cup: path('M5 9h10v4a4 4 0 0 1-4 4H9a4 4 0 0 1-4-4V9zM15 10h1.5a2.5 2.5 0 0 1 0 5H15M7 4v2M10 4v2M13 4v2'),
  bowl: path('M4 11h16a8 8 0 0 1-16 0zM9 7c0-1.5 1-1.5 1-3M14 7c0-1.5 1-1.5 1-3'),
  utensils: path('M7 3v8M5 3v5a2 2 0 0 0 4 0V3M7 11v10M17 21V3c-2.2 1.2-3.5 4-3.5 7.5H17'),
  snow: path('M12 3v18M4.2 7.5l15.6 9M19.8 7.5L4.2 16.5'),
  jar: path('M8 4h8M7 7h10v12a2 2 0 0 1-2 2H9a2 2 0 0 1-2-2V7zM7 11h10'),
  alert: path('M12 4.5l8.5 15h-17zM12 10v4M12 17v.1'),
  offline: path('M3 3l18 18M5 10.5a10 10 0 0 1 5-2.5M19 10.5a10 10 0 0 0-3.5-2M8.5 14a5.5 5.5 0 0 1 4.5-1.5M12 18v.1'),
  undo: path('M9 6L4 11l5 5M4 11h10a5.5 5.5 0 0 1 0 11h-3'),
  refresh: path('M20 11a8 8 0 1 0-2.3 6M20 5v6h-6'),
  clock: circle(12, 12, 8.5) + path('M12 7.5V12l3 2'),
  leaf: path('M5 19C5 10 10 5 19 5c0 9-5 14-14 14zM5 19l7-7'),
  edit: path('M4 20l1-4L16 5l3 3L8 19l-4 1zM14 7l3 3'),
  trash: path('M5 7h14M10 7V4h4v3M7 7l1 13h8l1-13'),
  camera: path('M4 8h3l1.5-2h7L17 8h3v11H4z') + circle(12, 13.5, 3.2),
  globe: circle(12, 12, 8.5) + path('M3.5 12h17M12 3.5c3 3 3 14 0 17M12 3.5c-3 3-3 14 0 17'),
  mail: rect(3, 5, 18, 14, 2.5) + path('M4 7l8 6 8-6'),
  lock: rect(5, 11, 14, 9, 2) + path('M8 11V8a4 4 0 0 1 8 0v3'),
  calendar: rect(4, 5, 16, 15, 3) + path('M4 10h16M9 3v4M15 3v4'),
  dots: circle(6, 12, 1.3) + circle(12, 12, 1.3) + circle(18, 12, 1.3),
};

export function icon(name, size) {
  const body = icons[name];
  if (!body) throw new Error(`unknown icon: ${name}`);
  const el = h('span.icon', { 'aria-hidden': 'true' });
  // The markup comes from the constants above, never from input.
  el.innerHTML = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">${body}</svg>`;
  if (size) el.style.fontSize = `${size}px`;
  return el;
}

/* ---------- avatar ---------- */

// Greens, teals and blues only, so a new name never lands on red or pink.
const hueOf = (name) => 80 + [...name].reduce((n, c) => (n * 31 + c.charCodeAt(0)) % 170, 7);

export function avatar(person = {}, { size = 42, ring = false } = {}) {
  const name = String(person.name ?? '').trim() || '?';
  const hue = person.hue ?? hueOf(name);
  return h('span.avatar', { class: ring ? 'ring' : '', style: { '--h': hue, '--size': `${size}px` }, 'aria-hidden': 'true' },
    person.photo ? h('img', { src: person.photo, alt: '' }) : name[0].toUpperCase());
}

/* ---------- segmented control ---------- */

export function segmented({ options, value, onchange, tone } = {}) {
  const opts = options.map((o) => (typeof o === 'object' ? o : { value: o, label: o }));
  let current = value ?? opts[0]?.value;
  const root = h('div.seg', { class: tone, role: 'radiogroup', style: { '--n': opts.length } }, h('i.seg-thumb'));
  const btns = opts.map((o) => h('button', { type: 'button', role: 'radio', onclick: () => set(o.value, true) }, o.label));
  root.append(...btns);
  function set(v, notify) {
    const i = opts.findIndex((o) => o.value === v);
    if (i < 0) return;
    const changed = v !== current;
    current = v;
    root.style.setProperty('--i', i);
    btns.forEach((b, j) => b.setAttribute('aria-checked', j === i));
    if (notify && changed && onchange) onchange(v);
  }
  Object.defineProperty(root, 'value', { get: () => current, set: (v) => set(v, false) });
  set(current, false);
  return root;
}

/* ---------- hash bookkeeping ---------- */

// Each page, sheet and menu with a route has one step in the browser's history. Closing it on screen
// takes that step back, so that every Back press closes one thing.

const pages = [];
const overlays = new Map(); // route -> close()
const baseUrl = () => location.pathname + location.search;
const bare = (route) => parseHash(route || '').route;

function hashFor(route, flag) {
  const r = bare(route);
  if (flag === 'ready') return r ? `#${r}` : '';
  return r ? `#${r}?state=${flag}` : `#${flag}`;
}
// Each step notes the pages under it, which a reload has to open again for Back to find them.
function stepState(route) {
  const open = pages.map((p) => bare(p.route)).filter(Boolean);
  const at = open.indexOf(bare(route));
  return { app: true, under: at < 0 ? open : open.slice(0, at) };
}

function setHash(route, mode) {
  const { route: now, flag } = parseHash(location.hash);
  if (now !== bare(route)) history[mode](stepState(route), '', baseUrl() + hashFor(route, flag));
}

let restoring = false; // what opens after a reload has its steps in history already
let linked = false; // a link has just made a step, for the first thing it opens to take over

const closed = []; // routes of what has closed and still has its step
let popping = null; // the hash being left while a step back is on its way
let ownMoves = 0; // hash changes of our own steps that have more to follow
const later = []; // routes opened while a step was on its way

function writeHash(route) {
  if (restoring) return;
  if (popping !== null) return void later.push(route);
  if (linked) {
    linked = false;
    return setHash(route, 'replaceState');
  }
  // What closed a moment ago still has the current step: the new one takes it over.
  if (closed.length && closed[0] === bare(location.hash)) {
    closed.shift();
    setHash(route, 'replaceState');
  } else setHash(route, 'pushState');
}

function dropHash(route) {
  if (!route) return;
  const unwritten = later.indexOf(route);
  if (unwritten >= 0) return void later.splice(unwritten, 1);
  // Left by Back or by a link, so history has moved already.
  if (popping === null && !closed.length && bare(location.hash) !== bare(route)) return;
  closed.push(bare(route));
  // Not at once: what takes its place in the same turn must be able to have its step.
  queueMicrotask(stepBack);
}

function stepBack() {
  if (popping !== null) return;
  while (closed.length) {
    if (closed.shift() !== bare(location.hash)) continue;
    popping = location.hash;
    addEventListener('popstate', onPop, { once: true });
    history.back();
    return;
  }
}

function onPop() {
  if (popping === null) return;
  const [left, arrived] = [popping, location.hash];
  popping = null;
  later.splice(0).forEach(writeHash);
  stepBack();
  if (popping !== null && arrived !== left) ownMoves++;
}

const wait = (ms) => new Promise((r) => setTimeout(r, ms));

/* ---------- movement ---------- */

// What is building gets a frame to be laid out and painted before it starts to move.
const afterBuild = (fn) => requestAnimationFrame(() => requestAnimationFrame(fn));

const moving = new WeakMap(); // element -> ends its movement
const stop = (el) => moving.get(el)?.();

// Updates are held back while the element moves; a new movement of it takes over from the old.
function move(el, ms) {
  stop(el);
  hold();
  const end = () => {
    if (!moving.delete(el)) return;
    clearTimeout(timer);
    release();
  };
  const timer = setTimeout(end, ms);
  moving.set(el, end);
}

// The screen that is uppermost once what covers it has gone.
const uppermost = () => pages.at(-1)?.el ?? shell.app;

// What tells a control from its neighbours: its own data-* and those of what it sits in.
function marksOf(el, screen) {
  const marks = [];
  for (let at = el; at && at !== screen; at = at.parentNode) {
    if (at.dataset && Object.keys(at.dataset).length) marks.push(JSON.stringify(at.dataset));
  }
  return marks.join();
}

// Gives the control that has focus now back later, also when its screen has drawn it anew.
function remember() {
  const opener = document.activeElement;
  const marks = opener?.dataset && Object.keys(opener.dataset).length ? marksOf(opener, uppermost()) : null;
  return () => {
    if (opener?.isConnected) return opener;
    if (marks === null) return null;
    const screen = uppermost();
    return [...screen.querySelectorAll(opener.localName)].find((el) => marksOf(el, screen) === marks);
  };
}

// Focus leaves with what is closing, unless it has already gone somewhere else.
function giveBack(closing, to) {
  const at = document.activeElement;
  if (at === document.body || closing.contains(at)) to?.focus({ preventScroll: true });
}

/* ---------- pushed pages ---------- */

// As in base.css: here a page lies over the overview alone, with the header in reach beside it.
const beside = globalThis.matchMedia?.('(min-width: 860px) and (min-height: 520px)');
let sheets = 0; // open now

function cover() {
  const wide = !!beside?.matches;
  shell.app.inert = pages.length > 0 && (!wide || sheets > 0);
  shell.sheet.inert = pages.length > 0 && wide;
}
beside?.addEventListener('change', cover);

export function push({ title = '', body, route, right, onClose, label = 'Back' } = {}) {
  const content = h('div.page-body');
  fill(content, body);
  const bar = h('div.page-bar', h('button.back', { type: 'button', onclick: () => page.close() }, icon('back'), label), right);
  const scroll = h('div.page-scroll', { tabindex: '-1' }, h('h1.page-title', title), content);
  const el = h('section.page.enter', { class: pages.length ? 'over' : '', 'aria-label': title }, bar, scroll);
  const below = pages.at(-1)?.el || shell.app;
  // Closed while another page is over it, it goes when that one does.
  const close = () => {
    if (pages.at(-1) === page) return closeTop();
    page.done = true;
  };
  const page = { el, body: content, route, onClose, opener: remember(), title: scroll.firstChild, close };
  pages.push(page);
  shell.pages.append(el);
  shell.pages.style.pointerEvents = 'auto';
  if (below !== shell.app) below.inert = true;
  cover();
  if (route) writeHash(route);
  scroll.focus({ preventScroll: true });
  afterBuild(() => {
    if (!pages.includes(page)) return;
    move(el, 500);
    el.classList.remove('enter');
    below.classList.add('under');
  });
  return page;
}

async function closeTop() {
  const page = pages.pop();
  const below = pages.at(-1)?.el || shell.app;
  if (below !== shell.app) below.inert = false;
  cover();
  giveBack(page.el, page.opener());
  page.el.inert = true;
  if (!pages.length) shell.pages.style.pointerEvents = '';
  stop(page.el);
  // A page closed before it ever moved has nowhere to go back from.
  if (!page.el.classList.contains('enter')) move(page.el, 480);
  below.classList.remove('under');
  page.el.classList.add('leave');
  dropHash(page.route);
  page.onClose?.();
  if (pages.at(-1)?.done) closeTop();
  await wait(480);
  page.el.remove();
}

export function back() {
  if (pages.length) return closeTop();
}

// Changing the address while a step back is on its way would have that step undo the change.
export async function leavePages(then) {
  while (pages.length) closeTop();
  stepBack();
  while (popping !== null) await new Promise((r) => addEventListener('popstate', r, { once: true }));
  then();
}

export const topRoute = () => bare(pages.at(-1)?.route);

/* ---------- overlays: bottom sheet, popover, toast ---------- */

// Open sheets and popovers, newest last, so Escape closes the top one.
const layers = [];
const track = (close) => layers.push(close);
const untrack = (close) => { const i = layers.indexOf(close); if (i >= 0) layers.splice(i, 1); };

const claimed = new Set(); // every route a sheet or menu has had

function claim(route, close) {
  if (!route) return;
  overlays.set(bare(route), close);
  claimed.add(bare(route));
  writeHash(route);
}
function unclaim(route) {
  if (!route) return;
  overlays.delete(bare(route));
  dropHash(route);
}

export function openSheet({ title, body, route, onClose } = {}) {
  const content = h('div.bsheet-body');
  fill(content, body);
  const scrim = h('div.scrim', { onclick: () => close() });
  const el = h('div.bsheet', { role: 'dialog', 'aria-label': title },
    h('div.bsheet-grip'),
    h('div.bsheet-head', h('h2.bsheet-title', title), h('button.icon-btn', { type: 'button', 'aria-label': 'Close', onclick: () => close() }, icon('close'))),
    content);
  const opener = remember();
  shell.layer.append(scrim, el);
  sheets++;
  cover();
  let open = true;
  afterBuild(() => {
    if (!open) return;
    move(el, 450);
    scrim.classList.add('on');
    el.classList.add('on');
  });
  async function close() {
    if (!open) return;
    open = false;
    untrack(close);
    sheets--;
    cover();
    giveBack(el, opener());
    scrim.inert = true;
    el.inert = true;
    stop(el);
    if (el.classList.contains('on')) move(el, 460);
    scrim.classList.remove('on');
    el.classList.remove('on');
    unclaim(route);
    onClose?.();
    await wait(460);
    scrim.remove();
    el.remove();
  }
  track(close);
  claim(route, close);
  return { el, body: content, close };
}

export function popover(anchor, items, { route } = {}) {
  const a = anchor.getBoundingClientRect();
  const s = shell.layer.getBoundingClientRect();
  const catcher = h('div.pop-catch', { onclick: () => close() });
  let i = 0;
  const el = h('div.pop', { role: 'menu', style: { top: `${a.bottom - s.top + 8}px`, right: `${s.right - a.right}px` } },
    items.map((it) => {
      const style = { '--i': i++ };
      if (it.divider) return h('hr.pop-sep', { style });
      return h('button.pop-item', { type: 'button', role: 'menuitem', style, onclick: () => { close(); it.onclick?.(); } }, it.icon && icon(it.icon), it.label);
    }));
  shell.layer.append(catcher, el);
  let open = true;
  async function close() {
    if (!open) return;
    open = false;
    untrack(close);
    giveBack(el, anchor);
    catcher.remove();
    el.inert = true;
    el.classList.add('closing');
    unclaim(route);
    await wait(150);
    el.remove();
  }
  track(close);
  claim(route, close);
  return { el, close };
}

let toasts = null;
let current = null; // the message on screen
const waiting = []; // those that wait for a message with a button to have had its time

// A message with a button, or one saying why a change was refused (`refusal`), keeps its place for its
// full time, so that what it offers or explains is not lost. Only a button the person asked for, or for
// a refusal another one, takes it sooner. `news` is a message they did not ask for, which waits too.
export function toast(message, { action, duration = 5000, news = false, refusal = false, passing = false } = {}) {
  const next = { message, action, duration, news, refusal };
  const keeps = (current?.action || current?.refusal) && current.el.isConnected && (current.message !== message || (!!current.action && !action));
  if (!keeps || (action && !news) || (refusal && current.refusal)) return show(next);
  // One that only confirms (`passing`) would be stale once the Undo has had its time.
  if (passing && current.action?.label === 'Undo') return;
  // As on screen, a plain one gives way to the next, a refusal to a later one, and nothing is said twice.
  for (let i = waiting.length - 1; i >= 0; i--) {
    const w = waiting[i];
    if (w.message === message || (!w.action && (!w.refusal || refusal))) waiting.splice(i, 1);
  }
  waiting.push(next);
}

function show({ message, action, duration, refusal }) {
  if (!toasts) { toasts = h('div.toasts', { role: 'status' }); shell.layer.append(toasts); }
  current?.close();
  // Closed before the button acts, so that what that says does not wait behind it.
  const press = () => { close(); action.onclick?.(); next(); };
  const el = h('div.toast', h('span', message), action && h('button.toast-action', { type: 'button', onclick: press }, action.label));
  toasts.append(el);
  el.getBoundingClientRect();
  el.classList.add('on');
  let open = true;
  async function close() {
    if (!open) return;
    open = false;
    current = null;
    clearTimeout(timer);
    el.inert = true;
    el.classList.remove('on');
    await wait(300);
    el.remove();
  }
  const next = () => { if (!current && waiting.length) show(waiting.shift()); };
  current = { message, action, refusal, el, close };
  const timer = setTimeout(() => { close(); next(); }, duration);
}

// For words that turned out not to hold: the message keeps its button and its time.
export function reword(from, to) {
  for (const m of [current, ...waiting]) {
    if (m?.message !== from) continue;
    m.message = to;
    if (m.el) m.el.firstChild.textContent = to;
  }
}

/* ---------- what did not load ---------- */

export function unloaded(title, again) {
  return h('div.k-empty', h('span.k-empty-art', icon('alert')), h('p.k-empty-title', title),
    h('button.btn.soft', { type: 'button', onclick: again }, icon('refresh'), 'Try again'));
}

/* ---------- routing ---------- */

const routes = new Map();

export function register(name, fn) {
  routes.set(name, fn);
}

// A reload or a Forward can land on such a step before its sheet has ever been open here.
export function stepOnly(route) {
  claimed.add(bare(route));
}

// Opens what a route names, as following a link to it would.
export function open(route) {
  const [name, ...args] = route.replace(/^\//, '').split('/');
  routes.get(name)?.(args);
}

export function openOnce(route) {
  const at = pages.findIndex((p) => bare(p.route) === bare(route));
  if (at < 0) return open(route);
  while (pages.length > at + 1) closeTop();
}

function onHash() {
  if (ownMoves) return void ownMoves--;
  const { route: hash } = parseHash(location.hash);
  const fresh = !history.state;
  if (fresh) history.replaceState(stepState(hash), '');
  for (const [route, close] of overlays) if (route !== hash) close();
  if (overlays.has(hash)) return;
  const at = pages.findIndex((p) => bare(p.route) === hash);
  const opens = routes.has(hash.replace(/^\//, '').split('/')[0]);
  // Forward onto a sheet that only its own screen can open would leave a step that shows nothing.
  if (at < 0 && !opens && claimed.has(hash)) return void history.back();
  // Anything else with nothing to open, a day of the week say, is the home screen under every page.
  if (at >= 0 || !opens) {
    while (pages.length > at + 1) closeTop();
    return;
  }
  // A sheet's link opens its page first, and the link's own step must not be left under that.
  linked = fresh;
  open(hash);
  linked = false;
}

export function startRouting() {
  // A held key repeats, and focus goes back to what opened a form as it closes: the repeats would
  // press that again.
  addEventListener('keydown', (e) => {
    if (e.key !== 'Enter' || !e.repeat || e.target.localName === 'textarea') return;
    e.preventDefault();
    e.stopPropagation();
  }, true);
  addEventListener('hashchange', onHash);
  addEventListener('keydown', (e) => {
    if (e.key !== 'Escape') return;
    if (layers.length) layers.at(-1)();
    else back();
  });
  const { route } = parseHash(location.hash);
  const step = history.state;
  if (step) {
    restoring = true;
    step.under?.forEach(open);
    onHash();
    restoring = false;
    return;
  }
  const opens = routes.has(route.split('/')[0]);
  if (!opens && !claimed.has(route)) return onHash();
  // Opened by the address of a page: the home screen goes under it, so that closing it stays here.
  setHash('', 'replaceState');
  history.replaceState({ app: true }, '');
  if (opens) open(route);
}

/* ---------- header and theme ---------- */

export function setHero({ title, sub, figure, unit } = {}) {
  const hero = shell.hero;
  if (title !== undefined) { fill(hero.title, title); fill(shell.slim.title, title); }
  if (sub !== undefined) fill(hero.sub, sub);
  if (figure !== undefined) {
    hero.figure.textContent = figure;
    hero.figure.classList.toggle('is-empty', /^[–—-]?$/.test(String(figure).trim()));
  }
  if (unit !== undefined) hero.unit.textContent = unit;
  const fig = hero.figure.textContent;
  fill(shell.slim.fig, fig ? [fig, hero.unit.textContent && h('small', hero.unit.textContent)] : null);
}

export function setTheme(mode) {
  if (mode === 'light' || mode === 'dark') document.documentElement.dataset.theme = mode;
  else delete document.documentElement.dataset.theme;
}

// The header collapses on a phone as the page scrolls; on a laptop the sheet scrolls by itself.
for (const el of [shell.app, shell.sheet]) {
  el.addEventListener('scroll', () => shell.root.classList.toggle('collapsed', el.scrollTop > 120), { passive: true });
}
