// The kitchen page: what is in the fridge, freezer and pantry, and what to buy more of.
import { h, icon, push, openSheet, toast, register, segmented, unloaded } from './kit.js';
import * as store from './store.js';
import { arrange, steadyList } from './shop.js';

const PLACES = [
  { value: 'fridge', label: 'Fridge', icon: 'fridge' },
  { value: 'freezer', label: 'Freezer', icon: 'snow' },
  { value: 'pantry', label: 'Pantry', icon: 'jar' },
];
const GROUPS = [{ key: 'useSoon', label: 'Use soon', icon: 'clock' }, ...PLACES.map((p) => ({ key: p.value, label: p.label, icon: p.icon }))];
// The same as the laptop layout's in the stylesheets.
const SIDE_BY_SIDE = '(min-width: 860px) and (min-height: 520px)';
const STANDING_ICON = { enough: 'check', 'buy-more': 'cart', 'might-run-short': 'alert', 'not-in-plan': 'minus' };
const LEVEL_NAME = Object.fromEntries(store.levels.map((l) => [l.id, l.label]));

const placeLabel = (id) => PLACES.find((p) => p.value === id).label;
const standingLabel = (id) => ({ enough: 'Enough', 'buy-more': 'Buy more', 'might-run-short': 'Might run short', 'not-in-plan': 'Not in plan' })[id];

function singular(unit) {
  if (unit === 'loaves') return 'loaf';
  if (/(x|ch|sh|ss)es$/.test(unit)) return unit.slice(0, -2);
  if (unit === 'leaves') return 'leaf';
  return unit.replace(/s$/, '');
}
// The words of a unit that take a plural, the same as the server's.
const COUNTED = new Set(('bag ball bar block bottle box bunch can carton clove cup dash fillet glass handful head jar knob leaf loaf '
  + 'pack packet piece pinch portion punnet rasher rib sachet scoop serving sheet slice sprig stalk stick strip tin tub wedge').split(' '));
function plural(unit) {
  const head = unit.split(/[,(]/)[0];
  for (const { 0: word, index } of head.matchAll(/[\p{L}\p{M}]+/gu)) {
    const one = word.toLowerCase();
    if (!COUNTED.has(one)) {
      // One that is plural already leaves nothing to do.
      if (COUNTED.has(singular(one))) break;
      continue;
    }
    const rest = unit.slice(index + word.length);
    if (one === 'leaf' || one === 'loaf') return `${unit.slice(0, index)}${word.slice(0, -1)}ves${rest}`;
    return `${unit.slice(0, index)}${word}${/(ch|sh|ss|x)$/.test(one) ? 'es' : 's'}${rest}`;
  }
  return unit;
}
const unitFor = (amount, unit) => (amount === 1 ? singular(unit) : amount > 1 ? plural(unit) : unit);
// Without the rounding, a step from 2.3 would arrive at 1.2999999999999998.
const stepped = (amount, by) => Math.max(0, Math.round((amount + by) * 1e6) / 1e6);
const find = (id) => store.getState().snapshot.kitchen.find((it) => it.id === id);

let page = null;
let unsubscribe = null;
let query = '';
let searching = false;
let placeFilter = 'all';
let ui = null;
let drawn = []; // what the page on screen was drawn from
let listLater = false;
let rows = new Map(); // item id -> its row and what the row shows
let sections = new Map(); // group key -> its section

/* ---------- page ---------- */

export function openKitchen({ later = false } = {}) {
  if (page) return page;
  query = '';
  searching = false;
  placeFilter = 'all';
  ui = buildFrame();
  drawn = [];
  listLater = later;
  rows = new Map();
  sections = new Map();
  page = push({
    title: 'Kitchen',
    route: 'kitchen',
    right: ui.notice,
    body: [ui.figure, ui.bar, ui.filter, ui.list],
    onClose: () => { unsubscribe?.(); unsubscribe = null; page = null; ui = null; },
  });
  unsubscribe = store.subscribe(render);
  render();
  return page;
}

function buildFrame() {
  const input = h('input.k-input', {
    type: 'search', 'aria-label': 'Search the kitchen', autocomplete: 'off', enterkeyhint: 'search',
    oninput: () => { query = input.value; refilter(); },
    onkeydown: (e) => { if (e.key === 'Escape') { e.stopPropagation(); setSearching(false); } },
  });
  const toggle = h('button.k-search-btn', { type: 'button', 'aria-label': 'Search', onclick: () => setSearching(true) }, icon('search'));
  const close = h('button.k-search-close', { type: 'button', 'aria-label': 'Close search', onclick: () => setSearching(false) }, icon('close'));
  const rest = h('span.k-search-rest', input, close);
  const pill = h('div.k-search', toggle, rest);
  rest.inert = true;
  function setSearching(on) {
    searching = on;
    pill.classList.toggle('open', on);
    bar.classList.toggle('searching', on);
    rest.inert = !on;
    toggle.setAttribute('aria-expanded', on);
    if (on) input.focus(); else { input.value = ''; query = ''; toggle.focus(); refilter(); }
  }
  const add = h('button.k-add', { type: 'button', 'aria-label': 'Add item', onclick: () => openItemSheet() }, icon('plus', 24));
  const bar = h('div.k-bar', pill, add);
  const filter = segmented({ options: [{ value: 'all', label: 'All' }, ...PLACES.map((p) => ({ value: p.value, label: p.label }))], value: placeFilter, onchange: (v) => { placeFilter = v; refilter(); } });
  filter.classList.add('k-filter');
  const figure = h('div.k-figure', h('div.k-figure-row', h('span.k-fig.num'), h('span.k-fig-unit', 'to buy')), h('p.k-summary'));
  // The banner stays the same nodes while its words change, so that a press on Retry is not lost.
  const alert = icon('alert');
  const off = icon('offline');
  const says = h('span');
  const again = h('button.btn.small.soft', { type: 'button', onclick: retry }, icon('refresh'), 'Retry');
  const banner = h('div.k-banner.bar-notice', { role: 'status' });
  const list = h('div.k-list');
  // Built once, so that a press on its button is not lost to a redraw.
  const failed = unloaded('Kitchen did not load', () => store.reload());
  const steady = steadyList(list, '.k-row', renderList);
  return { bar, add, figure, filter, input, pill, banner, alert, off, says, again, notice: h('div.k-notice'), list, failed, steady };
}

function render() {
  if (!ui) return;
  const state = store.getState();
  const { kitchen } = state.snapshot;
  const missing = store.missingCount();
  const from = [state.ready.stock, state.ready.plan, kitchen, missing, state.online, state.unsaved];
  if (from.every((v, i) => v === drawn[i])) return;
  drawn = from;
  const has = state.ready.stock && kitchen.length > 0;
  ui.figure.hidden = !has;
  ui.bar.hidden = !has;
  ui.filter.hidden = !has;
  ui.figure.querySelector('.k-fig').textContent = missing;
  const soon = kitchen.filter((it) => it.useSoon).length;
  ui.figure.querySelector('.k-summary').textContent = `${store.standingCounts()['might-run-short']} might run short, ${soon} to use soon`;
  renderNotice(state);
  if (!listLater) renderList();
}

function retry() {
  if (store.getState().expired) return store.blocked();
  if (!store.retry().ok) toast('Still offline');
}

function renderNotice(state) {
  const n = state.unsaved.length;
  const shown = !!n || !state.online;
  if (shown) {
    ui.says.textContent = [!state.online && 'Offline', n > 0 && `${n} not saved`].filter(Boolean).join(' · ');
    arrange(ui.banner, [state.online ? ui.alert : ui.off, ui.says, ui.again]);
  }
  arrange(ui.notice, shown ? [ui.banner] : []);
}

// For what the person changed about the view itself, which is drawn at once.
function refilter() {
  ui.steady.thaw();
  renderList();
}

function renderList() {
  if (!ui) return;
  const state = store.getState();
  const { kitchen } = state.snapshot;
  const q = query.trim().toLowerCase();
  if (ui.steady.holding()) return renderHeld(kitchen);
  // The plan says whether the first load failed: nothing else does.
  if (!state.ready.stock) return state.ready.plan === 'error' ? arrange(ui.list, [ui.failed]) : ui.list.replaceChildren(skeleton());
  if (!kitchen.length) {
    return ui.list.replaceChildren(emptyState('fridge', 'The kitchen is empty', h('button.btn.primary', { type: 'button', onclick: () => openItemSheet() }, icon('plus'), 'Add an item')));
  }
  const kept = focusedControl();
  ui.steady.draw(() => drawGroups(kitchen, q));
  const ids = new Set(kitchen.map((it) => it.id));
  for (const id of rows.keys()) if (!ids.has(id)) rows.delete(id);
  if (kept) ui.list.querySelector(`.k-row[data-id="${kept.id}"] [data-ctl="${kept.ctl}"]`)?.focus({ preventScroll: true });
}

// Under a run of presses nothing is added, taken out or moved to another group.
function renderHeld(kitchen) {
  const now = new Map(kitchen.map((it) => [it.id, it]));
  for (const [id, known] of rows) {
    const item = now.get(id);
    if (item) rowOf(item, known.group);
    else {
      known.el.classList.add('gone');
      known.shows = '';
    }
  }
}

function drawGroups(kitchen, q) {
  const groups = store.kitchenGroups();
  const parts = [];
  for (const g of GROUPS) {
    const items = groups[g.key].filter((it) => (placeFilter === 'all' || it.place === placeFilter) && (!q || it.name.toLowerCase().includes(q)));
    if (!items.length) continue;
    const section = sectionOf(g);
    section.count.textContent = items.length;
    arrange(section.rows, items.map((it) => rowOf(it, g.key)));
    parts.push(section.el);
  }
  if (!parts.length && q) {
    parts.push(emptyState('search', 'No matches', h('button.btn.soft.k-add-query', { type: 'button', onclick: () => openItemSheet(undefined, query.trim()) }, h('span', `Add ${query.trim()}`))));
  } else if (!parts.length) {
    parts.push(emptyState('fridge', `Nothing in the ${placeLabel(placeFilter).toLowerCase()}`));
  }
  arrange(ui.list, parts);
}

function sectionOf(group) {
  if (!sections.has(group.key)) {
    const count = h('small.num');
    const list = h('div.rows');
    const el = h('section.k-group', h('h2.head-row', h('span.k-group-name', icon(group.icon), group.label), count), list);
    sections.set(group.key, { el, count, rows: list });
  }
  return sections.get(group.key);
}

// A row is built once and changed in place: a press on one of its buttons is lost if the button is replaced.
function rowOf(item, group) {
  const unsaved = store.isUnsaved(`count:${item.id}`) || store.isUnsaved(`stock:${item.id}`);
  const shows = JSON.stringify([item, group, unsaved]);
  let known = rows.get(item.id);
  if (!known) rows.set(item.id, (known = row(item.id)));
  if (known.shows !== shows) {
    known.shows = shows;
    known.group = group;
    known.el.classList.remove('gone');
    known.update(item, group, unsaved);
  }
  return known.el;
}

// A row that moves to another group loses focus, so note which of its controls has it to put it back.
function focusedControl() {
  const el = document.activeElement;
  const rowEl = el && ui.list.contains(el) ? el.closest('.k-row[data-id]') : null;
  if (!rowEl || !el.dataset.ctl) return null;
  return { id: rowEl.dataset.id, ctl: el.dataset.ctl };
}

function emptyState(iconName, title, action) {
  return h('div.k-empty', h('span.k-empty-art', icon(iconName)), h('p.k-empty-title', title), action || null);
}

function skeleton() {
  return h('div.k-skeleton', { 'aria-hidden': 'true' }, [0, 1, 2, 3, 4, 5].map((i) =>
    h('div.k-row', h('div', h('i.bone', { style: { width: `${48 + (i * 17) % 30}%`, height: '18px' } }), h('i.bone', { style: { width: '30%', height: '14px', marginTop: '8px' } })), h('i.bone', { style: { width: '120px', height: '40px', borderRadius: '999px' } }))));
}

/* ---------- rows ---------- */

function row(id) {
  const standing = h('span.k-standing');
  const place = h('span.k-place');
  const unsaved = h('button.k-unsaved', { type: 'button', dataset: { ctl: 'unsaved' }, onclick: retry }, icon('refresh', 14), 'Not saved');
  const sub = h('div.k-sub');
  const name = h('button.k-name', { type: 'button', dataset: { ctl: 'name' }, onclick: () => find(id) && openItemSheet(id) });
  const el = h('div.k-row', { dataset: { id } }, h('div.k-main', name, sub));
  let kind = '';
  let control = null;
  return {
    el,
    update(item, group, isUnsaved) {
      el.dataset.shows = JSON.stringify([item.kind, item.amount, item.unit, item.level]);
      name.textContent = item.name;
      name.setAttribute('aria-label', `Edit ${item.name}`);
      const stands = store.standing(item);
      for (const other of Object.keys(STANDING_ICON)) standing.classList.toggle(other, other === stands);
      standing.replaceChildren(icon(STANDING_ICON[stands], 14), standingLabel(stands));
      if (group === 'useSoon') place.replaceChildren(icon(PLACES.find((p) => p.value === item.place).icon, 14), placeLabel(item.place));
      arrange(sub, [standing, group === 'useSoon' && place, isUnsaved && unsaved].filter(Boolean));
      sub.classList.toggle('unsaved', isUnsaved);
      if (kind !== item.kind) {
        el.classList.remove('count', 'level');
        el.classList.add((kind = item.kind));
        control = kind === 'count' ? stepper(id) : levels(id);
        arrange(el, [el.firstChild, ...control.nodes]);
      }
      control.update(item);
    },
  };
}

function stepper(id) {
  const step = (by) => () => {
    const now = find(id);
    if (!now || (by < 0 && now.amount <= 0)) return;
    if (store.send('kitchen.step', { id, was: now.amount, now: stepped(now.amount, by), unit: now.unit }, { label: now.name }).blocked) store.blocked();
  };
  const less = h('button.k-btn', { type: 'button', dataset: { ctl: 'less' }, onclick: step(-1) }, icon('minus'));
  const more = h('button.k-btn', { type: 'button', dataset: { ctl: 'more' }, onclick: step(1) }, icon('plus'));
  const figure = h('b.num');
  const unit = h('small');
  const group = h('div.k-step', { role: 'group' }, less, h('span.k-qty', figure, unit), more);
  return {
    nodes: [group],
    update(item) {
      group.setAttribute('aria-label', `${item.name} quantity`);
      less.setAttribute('aria-label', `One less ${item.name}`);
      less.setAttribute('aria-disabled', item.amount <= 0);
      more.setAttribute('aria-label', `One more ${item.name}`);
      figure.textContent = item.amount;
      unit.textContent = unitFor(item.amount, item.unit);
    },
  };
}

// The level shown may be a tick's and not a person's word, so the same one is sent too.
function setLevel(id, level) {
  const now = find(id);
  if (now && store.send('kitchen.update', { id, level }, { label: now.name, offline: true }).blocked) store.blocked();
}

function levels(id) {
  const word = h('span.k-level-word');
  const segs = store.levels.map((l, i) => h('button.k-seg', {
    type: 'button', role: 'radio', 'aria-label': l.label, title: l.label, dataset: { ctl: `seg${i}` }, onclick: () => setLevel(id, l.id),
  }, h('i')));
  const meter = h('div.k-meter', { role: 'radiogroup' }, segs);
  const full = h('button.k-full', { type: 'button', dataset: { ctl: 'plenty' }, onclick: () => setLevel(id, 'plenty') }, icon('plus', 14), 'Plenty');
  return {
    nodes: [word, h('div.k-levels', meter, full)],
    update(item) {
      const at = store.levels.findIndex((l) => l.id === item.level);
      word.textContent = LEVEL_NAME[item.level];
      meter.setAttribute('aria-label', `${item.name} amount`);
      segs.forEach((seg, i) => {
        seg.setAttribute('aria-checked', i === at);
        seg.classList.toggle('on', i <= at);
      });
      full.setAttribute('aria-label', `${item.name}: plenty`);
    },
  };
}

/* ---------- add and edit ---------- */

// What a typed quantity says, or null when it is not a number of zero or more.
function quantity(text) {
  const n = text.trim() ? Number(text.trim().replace(',', '.')) : NaN;
  return Number.isFinite(n) && n >= 0 ? n : null;
}

// What the form says that differs from what it opened with. A new kind starts the item afresh, so it
// brings its figures. A typed amount goes with the one it replaces, so that a tick or a step made
// meanwhile is not overwritten.
function changes(seed, draft) {
  const next = { name: draft.name.trim(), place: draft.place, useSoon: draft.useSoon, kind: draft.kind };
  const changed = Object.fromEntries(Object.entries(next).filter(([key, value]) => value !== seed[key]));
  if (draft.kind === 'count') {
    const unit = draft.unit.trim();
    const amount = quantity(draft.amount);
    if (changed.kind) Object.assign(changed, { unit, amount });
    else {
      if (unit !== seed.unit) changed.unit = unit;
      if (amount !== seed.amount) Object.assign(changed, { amount, was: seed.amount, wasUnit: seed.unit });
    }
  } else if (changed.kind) changed.level = 'some';
  return changed;
}

function openItemSheet(id, typed = '') {
  const found = id && find(id);
  const seed = found ? { ...found } : null;
  const draft = {
    name: seed?.name ?? typed,
    kind: seed?.kind ?? 'count',
    unit: seed?.kind === 'count' ? seed.unit : 'pieces',
    place: seed?.place ?? 'fridge',
    useSoon: !!seed?.useSoon,
    amount: String(seed?.amount ?? 1),
  };
  const save = h('button.btn.primary.block', { type: 'button', onclick: submit }, seed ? 'Save' : 'Add');
  const name = h('input.input', { type: 'text', value: draft.name, 'aria-label': 'Name', autocomplete: 'off', maxlength: 100, oninput: () => { draft.name = name.value; check(); } });
  const unit = h('input.input', { type: 'text', value: draft.unit, 'aria-label': 'Unit', autocomplete: 'off', maxlength: 24, oninput: () => { draft.unit = unit.value; check(); } });
  const unitField = h('label.field', h('span.label', 'Unit'), unit);
  const qty = h('input.k-qty-input.num', { type: 'text', inputmode: 'decimal', value: draft.amount, 'aria-label': 'Quantity', autocomplete: 'off', maxlength: 9, oninput: () => { draft.amount = qty.value; check(); } });
  const qtyUnit = h('small');
  const bump = (by) => () => {
    const now = quantity(draft.amount) ?? 0;
    if (by < 0 && now <= 0) return;
    qty.value = draft.amount = String(stepped(now, by));
    check();
  };
  const less = h('button.k-btn', { type: 'button', 'aria-label': 'One less', onclick: bump(-1) }, icon('minus'));
  const qtyField = h('div.field', h('span.label', 'Quantity'),
    h('div.k-step', { role: 'group', 'aria-label': 'Quantity' }, less, h('label.k-qty', qty, qtyUnit), h('button.k-btn', { type: 'button', 'aria-label': 'One more', onclick: bump(1) }, icon('plus'))));
  const pair = h('div.k-pair', unitField, qtyField);
  const kind = segmented({
    options: [{ value: 'count', label: 'Counted' }, { value: 'level', label: 'By level' }], value: draft.kind,
    onchange: (v) => { draft.kind = v; pair.hidden = v !== 'count'; check(); },
  });
  const place = segmented({ options: PLACES.map((p) => ({ value: p.value, label: p.label })), value: draft.place, onchange: (v) => { draft.place = v; } });
  const soon = h('button.k-switch', { type: 'button', role: 'switch', 'aria-checked': draft.useSoon, onclick: () => { draft.useSoon = !draft.useSoon; soon.setAttribute('aria-checked', draft.useSoon); } },
    h('span', icon('clock'), 'Use soon'), h('i.k-knob'));
  pair.hidden = draft.kind !== 'count';
  const present = h('p.k-present', { role: 'status' });
  present.hidden = true;
  let unwatch = null;
  let waiting = false;
  let closed = false;

  function check() {
    const amount = quantity(draft.amount);
    less.setAttribute('aria-disabled', !(amount > 0));
    qtyUnit.textContent = unitFor(amount, draft.unit.trim());
    save.disabled = waiting || !draft.name.trim() || (draft.kind === 'count' && amount === null);
  }

  const sheet = openSheet({
    onClose: () => { closed = true; unwatch?.(); },
    title: seed ? 'Edit item' : 'Add an item',
    route: seed ? `add/${seed.id}` : 'add',
    body: [
      h('label.field', h('span.label', 'Name'), name),
      h('div.field', h('span.label', 'Kind'), kind),
      pair,
      present,
      h('div.field', h('span.label', 'Place'), place),
      soon,
      save,
      seed ? h('button.btn.quiet.block', { type: 'button', onclick: remove }, icon('trash'), 'Remove') : null,
    ],
  });
  check();
  // The form closes and gives focus back to what opened it, which the same key press would press again.
  for (const field of [name, unit, qty]) field.addEventListener('keydown', (e) => {
    if (e.key !== 'Enter') return;
    e.preventDefault();
    if (!save.disabled) submit();
  });
  if (!seed) setTimeout(() => name.focus({ preventScroll: true }), 480);

  function submit() {
    if (waiting) return;
    const label = draft.name.trim();
    let result = null;
    const item = seed?.id ?? store.newId();
    const changed = seed && changes(seed, draft);
    if (seed) {
      if (Object.keys(changed).length) result = store.send('kitchen.update', { id: seed.id, ...changed }, { label });
    } else {
      const counted = draft.kind === 'count';
      result = store.send('kitchen.create', {
        id: item, name: label, place: draft.place, useSoon: draft.useSoon, kind: draft.kind,
        ...(counted ? { amount: quantity(draft.amount), unit: draft.unit.trim() } : { level: 'some' }),
      }, { label });
    }
    if (result?.blocked) return store.blocked();
    if (!result) return sheet.close();
    return answer(result, item);
  }

  // The form stays until the change is saved or kept to be sent later: refused, what was typed is still there.
  async function answer(result, item) {
    waiting = sheet.body.inert = true;
    check();
    let code = '';
    const stop = store.onNotice((n) => { code = n.code ?? code; });
    const saved = await result.saved;
    stop();
    waiting = sheet.body.inert = false;
    if (closed) return;
    if (saved || store.isUnsaved(`stock:${item}`)) return sheet.close();
    check();
    if (code !== 'changed') return;
    unwatch ??= store.subscribe(showPresent);
    showPresent();
  }

  // What the item holds now. The next save replaces this, and keeps what was typed.
  function showPresent() {
    const item = find(seed.id);
    if (!item) return;
    if (draft.unit.trim() === seed.unit && item.kind === 'count') draft.unit = unit.value = item.unit;
    Object.assign(seed, { kind: item.kind, unit: item.unit, amount: item.amount });
    present.hidden = false;
    present.textContent = `Now ${item.kind === 'count' ? `${item.amount} ${unitFor(item.amount, item.unit)}` : LEVEL_NAME[item.level]}`;
  }

  function remove() {
    const item = { ...(find(seed.id) ?? seed) };
    const at = store.getState().snapshot.kitchen.findIndex((it) => it.id === item.id);
    if (store.send('kitchen.remove', { id: item.id }, { label: item.name }).blocked) return store.blocked();
    sheet.close();
    // The patch shows the item again before the server has said so.
    const patch = (s) => { if (!s.kitchen.some((it) => it.id === item.id)) s.kitchen.splice(at, 0, { ...item }); };
    const undo = () => { if (store.send('kitchen.restore', { id: item.id }, { label: item.name, patch }).blocked) store.blocked(); };
    toast(`${item.name} removed`, { action: { label: 'Undo', onclick: undo } });
  }
}

/* ---------- mount ---------- */

export function mount() {
  register('kitchen', () => { openKitchen(); });
  register('add', ([id]) => {
    // On a phone, building the list first would hold the sheet back, and the sheet hides the list anyway.
    // Where the two are side by side, a list that came late would be seen to pop in.
    openKitchen({ later: !globalThis.matchMedia?.(SIDE_BY_SIDE).matches });
    openItemSheet(id);
    setTimeout(() => { listLater = false; renderList(); }, 500);
  });
}
