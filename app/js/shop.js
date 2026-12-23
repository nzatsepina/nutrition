// Shopping page: three lists, viewed one, several or all together, with ticking, adding and moving.
import { h, icon, push, openSheet, register, segmented, stepOnly, toast, unloaded } from './kit.js';
import * as store from './store.js';
import { amountText } from './store.js';

const picked = new Set(); // list ids in view; empty means "not chosen yet", which shows all
let page = null;
let stopListening = null;
let ui = null;
let notice = null; // in the page's bar
let failed = null; // what stands for a first load that failed
let drawn = []; // what the page on screen was drawn from
const SHORT = { market: 'Market', delivery: 'Delivery', topup: 'Top-up' };

// Puts these nodes in the parent, in order, moving as few as it can: a node that is moved loses
// focus and starts its animation again.
export function arrange(parent, nodes) {
  const at = document.activeElement;
  const wanted = new Set(nodes);
  for (const child of [...parent.children]) if (!wanted.has(child)) child.remove();
  nodes.forEach((node, i) => { if (parent.children[i] !== node) parent.insertBefore(node, parent.children[i] ?? null); });
  if (at !== document.activeElement && at?.isConnected) at.focus({ preventScroll: true });
}

// Nobody can have aimed at where the rows now are until this long after they moved.
const SETTLE_MS = 250;
// How long after the last press on a row's buttons the rows stay where they are.
const REST_MS = 1500;
// How far a finger may slide between going down and letting go, and still press what it went down on.
const SLIP_PX = 10;
// Any of these may end a press: a menu or another window can swallow the letting go, and a mouse that
// leaves the window with its button down only says that it moved.
const LET_GO = ['pointerup', 'pointercancel', 'pointerout', 'pointermove', 'contextmenu', 'blur'];

const within = (box, x, y) => x >= box.left && x < box.right && y >= box.top && y < box.bottom;

// Keeps rows from moving under presses. From a press on a row's button until the presses stop for
// a moment, `holding()` is true: the caller then changes rows in place only, and their heights are
// fixed; `rest` then draws the list as it has become. A pointer's press just after rows moved goes to
// the button that stood at that point before, unless its row, which says in `data-shows` what a press
// on it would change, no longer shows what it did. Draw the list through `draw`.
export function steadyList(list, selector, rest) {
  let moved = null; // the buttons as they last stood long enough to be aimed at, and when they moved
  let aimed = null; // where the pointer went down, and the button meant, where that is not the one under it
  let drawing = false;
  let held = false;
  let resting = 0;
  let letGo = null;
  const checkedBefore = new Map(); // each button's state from before the presses that hold the rows
  const rows = () => [...list.querySelectorAll(selector)];
  const top = () => list.getBoundingClientRect().top;
  const inRow = (target) => target.closest('button')?.closest(selector);
  const thaw = () => {
    clearTimeout(resting);
    held = false;
    aimed = null;
    checkedBefore.clear();
    for (const row of rows()) {
      row.classList.remove('held');
      row.style.height = '';
    }
  };
  const draw = (change) => {
    if (drawing) return change();
    // Where the list was scrolled since the last move, what stood where before it says nothing.
    const chained = moved && performance.now() - moved.at < SETTLE_MS && moved.top === top();
    const before = rows().map((row) => ({
      row,
      top: row.getBoundingClientRect().top,
      buttons: [...row.querySelectorAll('button')].map((el) => ({
        el, row, box: el.getBoundingClientRect(), shows: row.dataset.shows,
        checked: checkedBefore.has(el) ? checkedBefore.get(el) : el.getAttribute('aria-checked'),
      })),
    }));
    drawing = true;
    try {
      change();
    } finally {
      drawing = false;
    }
    if (before.every((b) => b.row.isConnected && b.row.getBoundingClientRect().top === b.top)) return;
    moved = { at: performance.now(), top: top(), buttons: chained ? moved.buttons : before.flatMap((b) => b.buttons) };
  };
  const hold = () => {
    clearTimeout(resting);
    if (held) return;
    held = true;
    // A row that grew would push down the ones under it.
    for (const row of rows()) {
      for (const el of row.querySelectorAll('button')) checkedBefore.set(el, el.getAttribute('aria-checked'));
      row.style.height = `${row.getBoundingClientRect().height}px`;
      row.classList.add('held');
    }
  };
  const restSoon = () => {
    clearTimeout(resting);
    if (held) resting = setTimeout(() => draw(() => { thaw(); rest(); }), REST_MS);
  };
  list.addEventListener('pointerdown', (e) => {
    aimed = null;
    if (e.button) return; // only the main one makes a click
    const { clientX: x, clientY: y } = e;
    if (moved && performance.now() - moved.at < SETTLE_MS && moved.top === top()) {
      const meant = moved.buttons.find(({ box }) => within(box, x, y));
      if (meant?.el !== (e.target.closest('button') ?? undefined)) aimed = { x, y, meant };
    }
    // A box somebody else has just changed looks as it was to whoever presses it, so the press does nothing.
    const changed = inRow(e.target)?.dataset.theirs;
    if (!aimed && changed && performance.now() - changed < SETTLE_MS && e.target.closest('button').getAttribute('aria-checked') !== null) aimed = { x, y };
    if (!aimed && !inRow(e.target)) return;
    hold();
    letGo?.abort();
    letGo = new AbortController();
    const { signal } = letGo;
    // Not while capturing, which would also hear a button lose focus to the one pressed.
    for (const type of LET_GO) {
      window.addEventListener(type, (end) => {
        const inWindow = { left: 0, top: 0, right: window.innerWidth, bottom: window.innerHeight };
        if (type === 'pointerout' && end.relatedTarget) return;
        if (type === 'pointermove' && within(inWindow, end.clientX, end.clientY)) return;
        letGo.abort();
        restSoon();
      }, { signal });
    }
  }, true);
  list.addEventListener('click', (e) => {
    // A click from a key has no detail, and one may come with no pointer gone down for it.
    const aim = e.detail ? aimed : null;
    if (e.detail) aimed = null;
    if (!aim) {
      if (!inRow(e.target)) return;
      hold();
      restSoon();
      return;
    }
    e.stopPropagation();
    const { x, y, meant } = aim;
    if (!meant?.el.isConnected) return;
    const near = within(meant.box, e.clientX, e.clientY) || Math.hypot(e.clientX - x, e.clientY - y) <= SLIP_PX;
    if (!near || meant.row.dataset.shows !== meant.shows || meant.el.getAttribute('aria-checked') !== meant.checked) return;
    meant.el.focus({ preventScroll: true });
    meant.el.click();
  }, true);
  return { holding: () => held, thaw, draw };
}

const snap = () => store.getState().snapshot;
const findRow = (key) => snap().shop.find((r) => r.row === key);

const selection = () => {
  const ids = snap().lists.map((l) => l.id);
  return picked.size ? ids.filter((id) => picked.has(id)) : ids;
};

function choose(id) {
  const ids = snap().lists.map((l) => l.id);
  const now = selection();
  picked.clear();
  if (now.length === ids.length) picked.add(id); // from "all", a tap narrows to that list
  else {
    const next = now.includes(id) ? now.filter((x) => x !== id) : [...now, id];
    (next.length ? next : now).forEach((x) => picked.add(x));
  }
  ui.steady.thaw();
  redraw();
}

function chooseAll() {
  picked.clear();
  ui.steady.thaw();
  redraw();
}

let ticking = false; // the person's own press is being drawn
const own = new Map(); // row -> the person's tick or untick of it that is not answered yet

function tick(key, box) {
  box.classList.remove('shop-box-pop');
  ticking = true;
  const result = store.toggleTick(key);
  ticking = false;
  if (result.blocked) return store.blocked();
  if (result.missing) return;
  own.set(key, result.id);
  result.saved.then(() => { if (own.get(key) === result.id) own.delete(key); });
  void box.offsetWidth; // so that a pop still running starts again
  box.classList.add('shop-box-pop');
}

function retry() {
  if (store.getState().expired) return store.blocked();
  const result = store.retry();
  if (!result.ok) return toast('Still offline');
  result.done.then(({ ok, saved }) => { if (ok && saved) toast(`${saved} saved`); });
}

/* ---------- adding, moving and removing ---------- */

const listOptions = () => snap().lists.map((l) => ({ value: l.id, label: SHORT[l.id] }));

function openAddSheet() {
  const ids = selection();
  let list = ids.length === 1 ? ids[0] : ''; // empty lets the server put it where it was last
  const name = h('input.input', { type: 'text', 'aria-label': 'Name', autocomplete: 'off', maxlength: 100, oninput: () => check() });
  const amount = h('input.input', { type: 'text', 'aria-label': 'Amount', autocomplete: 'off', maxlength: 50 });
  const lists = segmented({ options: listOptions(), value: list || 'none', onchange: (v) => { list = v; lists.classList.remove('shop-unset'); } });
  if (!list) lists.classList.add('shop-unset');
  const add = h('button.btn.primary.block', { type: 'button', onclick: submit }, 'Add');
  let waiting = false;
  const check = () => { add.disabled = waiting || !name.value.trim(); };
  for (const field of [name, amount]) field.addEventListener('keydown', onEnter);
  // The form closes and gives focus back to "Add item", which the same key press would press again.
  function onEnter(e) {
    if (e.key !== 'Enter') return;
    e.preventDefault();
    submit();
  }
  const sheet = openSheet({
    title: 'Add an item',
    route: 'shop-add',
    body: [
      h('label.field', h('span.label', 'Name'), name),
      h('label.field', h('span.label', 'Amount'), amount),
      h('div.field', h('span.label', 'List'), lists),
      add,
    ],
  });
  check();
  setTimeout(() => name.focus({ preventScroll: true }), 480);

  // The form stays until the item is saved or kept to be sent later: refused, what was typed is still there.
  async function submit() {
    const label = name.value.trim();
    if (!label || waiting) return;
    const result = store.send('shop.add', { name: label, amount: amount.value.trim(), list }, { label });
    if (result.blocked) return store.blocked();
    waiting = sheet.body.inert = true;
    check();
    const saved = await result.saved;
    waiting = sheet.body.inert = false;
    check();
    if (saved || store.isUnsaved(`shop:${label}`)) sheet.close();
  }
}

// Something added is still to buy. What the plan needs stays, and what was bought stays until its tick is taken back.
const removable = (row) => row.addedAmount != null && !row.ticked;

function openRowSheet(key) {
  const row = findRow(key);
  if (!row) return;
  const lists = segmented({
    options: listOptions(), value: row.list || 'none',
    onchange: (list) => {
      if (store.send('shop.move', { row: key, list }, { label: row.name }).blocked) {
        lists.value = row.list;
        return store.blocked();
      }
      sheet.close();
    },
  });
  if (!row.list) lists.classList.add('shop-unset');
  const sheet = openSheet({
    title: row.name,
    route: 'shop-row',
    body: [
      amountText(row) !== row.buy && h('div.field', h('span.label', 'Needed'), h('span.num', { style: { paddingLeft: 'var(--s5)' } }, amountText(row))),
      h('div.field', h('span.label', 'List'), lists),
      removable(row) ? h('button.btn.quiet.block', { type: 'button', onclick: remove }, icon('trash'), 'Remove') : null,
    ],
  });

  async function remove() {
    // The row may have been renamed or bought while its options were open.
    const now = findRow(store.rowNow(key)) ?? row;
    if (!removable(now)) return sheet.close();
    const again = { name: now.name, amount: now.addedAmount, list: now.list };
    const sent = store.send('shop.remove', { row: key }, { label: now.name });
    if (sent.blocked) return store.blocked();
    sheet.close();
    // Whether the row stays is the server's to say: the kitchen may cover what the plan needs.
    const saved = await sent.saved;
    const at = store.rowNow(key);
    // A refusal has its own message.
    if (!saved && !store.isUnsaved(`row:${at}`)) return;
    const stays = !!findRow(at);
    const undo = () => { if (store.send('shop.add', again, { label: again.name }).blocked) store.blocked(); };
    // A row that stays is where it was without being told a list.
    if (stays) again.list = '';
    toast(stays ? `Addition removed, ${again.name} stays on the list` : `${again.name} removed`, { action: { label: 'Undo', onclick: undo } });
  }
}

// The store says only that a change was not saved.
const REFUSED = {
  'shop.add': { invalid: 'that amount cannot be used' },
  'shop.tick': { invalid: 'somebody changed how much is needed' },
  'shop.remove': { 'not-removable': 'nothing added is left to remove' },
  'shop.move': { 'not-found': 'it is no longer on the list' },
};
const REFUSED_ANY = { 'given-up': 'it could not be sent', changed: 'somebody changed it first' };

function sayRefused({ code, type, message }) {
  if (code === 'too-late') toast('Too late to untick', { refusal: true });
  else if (type?.startsWith('shop.')) toast(`${message}: ${REFUSED[type]?.[code] ?? REFUSED_ANY[code] ?? 'the server would not take it'}`, { refusal: true });
}

/* ---------- page ---------- */

const bar = () => {
  // Slid into place from the left: a change of width would not run off the main thread.
  const fill = h('i', { style: { transform: 'translateX(-100%)' } });
  const el = h('div.track', fill);
  return { el, set: (done, total) => { fill.style.transform = `translateX(${total ? (done / total) * 100 - 100 : -100}%)`; } };
};

function buildChip(list) {
  const day = h('span.shop-chip-day-name', list.day);
  const mark = h('span');
  const count = h('span.shop-chip-n.num');
  const progress = bar();
  const el = h('button.shop-chip', { type: 'button', dataset: { list: list.id }, onclick: () => choose(list.id) },
    h('span.shop-chip-day', day, mark), h('span.shop-chip-name', SHORT[list.id]), count, progress.el);
  let on = null;
  return {
    el,
    update(isOn) {
      const { done, total } = store.shopProgress([list.id]);
      if (on !== isOn) {
        on = isOn;
        el.classList.toggle('on', on);
        el.setAttribute('aria-pressed', on);
        mark.replaceChildren(...(on ? [icon('check', 14)] : []));
      }
      count.textContent = `${done} of ${total}`;
      progress.set(done, total);
    },
  };
}

function buildRow(key) {
  const box = h('span.shop-box', { onanimationend: () => box.classList.remove('shop-box-pop') });
  const name = h('span.shop-name');
  const needs = h('ul.shop-needs');
  const tags = h('span.shop-tags');
  // Laid over the row's lower padding, so that the row keeps its height.
  const mark = h('span.shop-unsaved', icon('alert', 14), 'Not saved');
  const qty = h('span.shop-qty.num');
  const item = h('button.shop-item', { type: 'button', role: 'checkbox', dataset: { id: key }, onclick: () => tick(key, box) },
    box, h('span.shop-main', name, needs, tags), qty);
  const more = h('button.shop-more', { type: 'button', dataset: { more: key }, onclick: () => openRowSheet(key) }, icon('dots', 20));
  const el = h('li.shop-row', item, more);
  let seen = '';
  let ticked = null;
  return {
    el,
    // The list no longer has this row, which keeps its place until the others may move.
    gone() {
      el.classList.add('gone');
      el.classList.remove('done');
      item.setAttribute('aria-checked', false);
      item.setAttribute('aria-disabled', true);
      box.replaceChildren();
      seen = '';
      ticked = null;
    },
    // tag names the row's list where more than one is in view.
    update(row, tag, dayLabel) {
      // An added item is under `shop:` until the server has named its row.
      const unsaved = ['tick', 'row'].some((kind) => store.isUnsaved(`${kind}:${key}`)) || store.getState().unsaved.some(({ key: waiting }) => waiting.startsWith('shop:') && store.nameKey(waiting.slice(5)) === store.nameKey(row.name));
      const dishes = new Map();
      for (const { dishId, dishName, date } of row.needs) {
        if (!dishes.has(dishId)) dishes.set(dishId, { dishName, days: new Set() });
        dishes.get(dishId).days.add(dayLabel(date));
      }
      const days = [...dishes.values()].slice(0, 4).map((d) => [d.dishName, [...d.days].join(', ')]);
      const next = JSON.stringify([row.name, row.ticked, row.buy, days, tag, unsaved]);
      if (next === seen) return;
      seen = next;
      const shows = JSON.stringify([row.ticked, row.buy]);
      // The answer to one's own tick may change it back, and a changed amount alone leaves the box as it was.
      if (!ticking && !own.has(key) && el.dataset.shows && JSON.parse(el.dataset.shows)[0] !== row.ticked) el.dataset.theirs = performance.now();
      el.dataset.shows = shows;
      el.classList.remove('gone');
      item.setAttribute('aria-disabled', false);
      if (ticked !== row.ticked) {
        ticked = row.ticked;
        el.classList.toggle('done', ticked);
        item.setAttribute('aria-checked', ticked);
        box.replaceChildren(...(ticked ? [icon('check', 18)] : []));
      }
      name.textContent = row.name;
      needs.replaceChildren(...days.map(([dish, day]) => h('li', h('span.shop-need-dish', dish), h('b', day))));
      if (unsaved) item.append(mark); else mark.remove();
      tags.hidden = !tag;
      // A row the server has not placed yet keeps the line its list's name will take.
      tags.replaceChildren(...(tag ? [h('span.shop-tag', { class: row.list ? '' : 'blank' }, row.list ? tag : '\u00a0')] : []));
      qty.textContent = row.buy;
      more.setAttribute('aria-label', `Options for ${row.name}`);
    },
  };
}

function skeleton() {
  return h('div.shop-skeleton', { 'aria-busy': 'true', 'aria-label': 'Loading' },
    h('i.bone.sk-fig'), h('i.bone.sk-bar'),
    h('div.shop-chips', [0, 1, 2].map(() => h('i.bone.sk-chip'))),
    [0, 1, 2, 3, 4].map(() => h('div.sk-row', h('i.bone.sk-box'), h('div', h('i.bone.sk-l1'), h('i.bone.sk-l2')))));
}

const buildNotice = () => h('div.shop-banner.bar-notice', { role: 'status' },
  h('span.shop-banner-text'),
  h('button.btn.soft.small', { type: 'button', onclick: retry }, icon('refresh', 16), 'Retry'));

function buildFrame() {
  const done = h('span.shop-fig', { 'aria-hidden': 'true' });
  const of = h('span.shop-of', { 'aria-hidden': 'true' });
  const said = h('span.sr');
  const add = h('button.k-add.shop-add', { type: 'button', 'aria-label': 'Add item', onclick: openAddSheet }, icon('plus', 24));
  const progress = bar();
  const allMark = h('span');
  const all = h('button.shop-all', { type: 'button', onclick: chooseAll }, allMark, 'All');
  const chips = h('div.shop-chips');
  const list = h('ul.shop-list');
  const emptyLabel = h('p.shop-empty-label');
  const empty = h('div.shop-empty', h('span.shop-empty-mark', icon('cart', 36)), emptyLabel);
  const steady = steadyList(list, '.shop-row', redraw);
  const nodes = [
    h('div.shop-summary', h('div.shop-figure', done, of, said, add), progress.el),
    h('div.shop-pick', h('div.shop-pick-head', h('span.label', 'Lists'), all), chips),
    list,
    empty,
  ];
  return { nodes, steady, done, of, said, progress, all, allMark, chips, list, empty, emptyLabel, chipsById: new Map(), rows: new Map() };
}

function drawBanner(state) {
  const count = state.unsaved.length;
  notice.hidden = state.online && !count;
  notice.firstChild.replaceChildren(...[
    !state.online && h('span.shop-banner-flag', icon('offline', 18), 'Offline'),
    count > 0 && h('span', `${count} not saved`),
  ].filter(Boolean));
  notice.lastChild.hidden = !count;
}

function render() {
  if (!page) return;
  const state = store.getState();
  const { shop, lists, today } = state.snapshot;
  const from = [state.ready.shop, state.ready.plan, shop, lists, today, state.online, state.unsaved];
  if (from.every((v, i) => v === drawn[i])) return;
  drawn = from;
  if (!state.ready.shop) {
    ui = null;
    // The plan says whether the first load failed: nothing else does.
    if (state.ready.plan === 'error') arrange(page.body, [failed]);
    else page.body.replaceChildren(skeleton());
    return;
  }
  if (!ui) {
    ui = buildFrame();
    page.body.replaceChildren(...ui.nodes);
  }
  drawBanner(state);

  const ids = selection();
  const all = ids.length === lists.length;
  const { done, total } = store.shopProgress(ids);
  ui.done.textContent = done;
  ui.of.textContent = `of ${total}`;
  ui.said.textContent = `${done} of ${total} ticked`;
  ui.progress.set(done, total);
  ui.all.setAttribute('aria-pressed', all);
  ui.allMark.replaceChildren(...(all ? [icon('check', 14)] : []));

  for (const list of lists) if (!ui.chipsById.has(list.id)) ui.chipsById.set(list.id, buildChip(list));
  arrange(ui.chips, lists.map((l) => {
    const chip = ui.chipsById.get(l.id);
    chip.update(ids.includes(l.id));
    return chip.el;
  }));

  // A week or more ahead the weekday alone would name two days.
  const dayLabel = (date) => {
    const { short } = store.dayOf(date);
    return Date.parse(date) - Date.parse(today) >= 7 * 864e5 ? `${short}\u00a0${Number(date.slice(8))}` : short;
  };
  const byId = Object.fromEntries(lists.map((l) => [l.id, l]));
  const update = (view, row) => view.update(row, ids.length > 1 && (row.list ? `${SHORT[row.list]} · ${byId[row.list].day}` : 'unplaced'), dayLabel);
  // Under a run of presses nothing is added, taken out or reordered.
  if (ui.steady.holding()) {
    const now = new Map(shop.map((r) => [r.row, r]));
    for (const [key, view] of ui.rows) {
      const row = now.get(key) ?? now.get(store.rowNow(key));
      if (row) update(view, row);
      else view.gone();
    }
    return;
  }
  // A row just added may have no list until the server places it, so it shows in every view.
  const shown = shop.filter((r) => !r.list || ids.includes(r.list)).sort((a, b) => a.ticked - b.ticked); // stable: ticked sink below pending
  ui.steady.draw(() => arrange(ui.list, shown.map((row) => {
    if (!ui.rows.has(row.row)) ui.rows.set(row.row, buildRow(row.row));
    const view = ui.rows.get(row.row);
    update(view, row);
    return view.el;
  })));
  ui.list.hidden = !shown.length;
  ui.empty.hidden = !!shown.length;
  ui.emptyLabel.textContent = shop.length ? 'Nothing on this list' : 'Nothing to buy';
  const kept = new Set(shop.map((r) => r.row));
  for (const key of ui.rows.keys()) if (!kept.has(key)) ui.rows.delete(key);
}

// For what the person changed about the view itself.
function redraw() {
  drawn = [];
  render();
}

export function openShop() {
  if (page) return page;
  ui = null;
  notice = buildNotice();
  notice.hidden = true;
  // Built once, so that a press on its button is not lost to a redraw.
  failed = unloaded('Shopping did not load', () => store.reload());
  page = push({
    title: 'Shopping', route: 'shop', right: notice,
    onClose: () => { stopListening?.(); stopListening = null; page = null; ui = null; },
  });
  stopListening = store.subscribe(render);
  redraw();
  return page;
}

export function mount() {
  register('shop', openShop);
  register('shop-add', () => { openShop(); openAddSheet(); });
  stepOnly('shop-row');
  // Told after the general "was not saved", so this takes its place.
  store.onNotice(sayRefused);
}
