// The kitchen page: what is in the fridge, freezer and pantry, and what to buy more of.
import { h, icon, push, openSheet, toast, register, segmented } from './kit.js';
import * as store from './store.js';

const PLACES = [
  { value: 'fridge', label: 'Fridge', icon: 'fridge' },
  { value: 'freezer', label: 'Freezer', icon: 'snow' },
  { value: 'pantry', label: 'Pantry', icon: 'jar' },
];
const GROUPS = [{ key: 'useSoon', label: 'Use soon', icon: 'clock' }, ...PLACES.map((p) => ({ key: p.value, label: p.label, icon: p.icon }))];
const STANDING_ICON = { enough: 'check', 'buy-more': 'cart', 'might-run-short': 'alert', 'not-in-plan': 'minus' };
const LEVEL_NAME = Object.fromEntries(store.levels.map((l) => [l.id, l.label]));

const placeLabel = (id) => PLACES.find((p) => p.value === id).label;
const standingLabel = (id) => ({ enough: 'Enough', 'buy-more': 'Buy more', 'might-run-short': 'Might run short', 'not-in-plan': 'Not in plan' })[id];

function singular(unit) {
  if (unit === 'loaves') return 'loaf';
  if (/(x|ch|sh|ss)es$/.test(unit)) return unit.slice(0, -2);
  return unit.replace(/s$/, '');
}
const unitFor = (item) => (item.count === 1 ? singular(item.unit) : item.unit);

let page = null;
let unsubscribe = null;
let query = '';
let searching = false;
let placeFilter = 'all';
let ui = null;

/* ---------- page ---------- */

export function openKitchen() {
  if (page) return page;
  query = '';
  searching = false;
  placeFilter = 'all';
  ui = buildFrame();
  page = push({
    title: 'Kitchen',
    route: 'kitchen',
    body: [ui.figure, ui.bar, ui.notice, ui.filter, ui.list],
    onClose: () => { unsubscribe?.(); unsubscribe = null; page = null; ui = null; },
  });
  unsubscribe = store.subscribe(render);
  render();
  return page;
}

function buildFrame() {
  const input = h('input.k-input', {
    type: 'search', 'aria-label': 'Search the kitchen', autocomplete: 'off', enterkeyhint: 'search',
    oninput: () => { query = input.value; renderList(); },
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
    if (on) input.focus(); else { input.value = ''; query = ''; toggle.focus(); renderList(); }
  }
  const add = h('button.k-add', { type: 'button', 'aria-label': 'Add item', onclick: () => openItemSheet() }, icon('plus', 24));
  const bar = h('div.k-bar', pill, add);
  const filter = segmented({ options: [{ value: 'all', label: 'All' }, ...PLACES.map((p) => ({ value: p.value, label: p.label }))], value: placeFilter, onchange: (v) => { placeFilter = v; renderList(); } });
  filter.classList.add('k-filter');
  const figure = h('div.k-figure', h('div.k-figure-row', h('span.k-fig.num'), h('span.k-fig-unit', 'to buy')), h('p.k-summary'));
  return { bar, add, figure, filter, input, pill, notice: h('div.k-notice'), list: h('div.k-list') };
}

function render() {
  if (!ui) return;
  const state = store.getState();
  const missing = store.missingCount();
  const has = state.ready.stock && state.stock.length > 0;
  const counts = store.standingCounts();
  const soon = state.stock.filter((it) => it.useSoon).length;
  ui.figure.hidden = !has;
  ui.bar.hidden = !has;
  ui.filter.hidden = !has;
  ui.figure.querySelector('.k-fig').textContent = missing;
  ui.figure.querySelector('.k-summary').textContent = `${counts['might-run-short']} might run short, ${soon} to use soon`;
  renderNotice(state);
  renderList();
}

function renderNotice(state) {
  const n = state.unsaved.length;
  const retry = () => {
    const r = store.retry();
    if (!r.ok) toast('Still offline');
  };
  ui.notice.replaceChildren(...(!n && state.online ? [] : [
    h('div.k-banner', { role: 'status' },
      icon(state.online ? 'alert' : 'offline'),
      h('span', [!state.online && 'Offline', n > 0 && `${n} not saved`].filter(Boolean).join(' · ')),
      n || !state.online ? h('button.btn.small.soft', { type: 'button', onclick: retry }, icon('refresh'), 'Retry') : null),
  ]));
}

function renderList() {
  if (!ui) return;
  const state = store.getState();
  const q = query.trim().toLowerCase();
  if (!state.ready.stock) return ui.list.replaceChildren(skeleton());
  if (!state.stock.length) {
    return ui.list.replaceChildren(emptyState('fridge', 'The kitchen is empty', h('button.btn.primary', { type: 'button', onclick: () => openItemSheet() }, icon('plus'), 'Add an item')));
  }
  const kept = focusedControl();
  const groups = store.stockGroups();
  const parts = [];
  let shown = 0;
  for (const g of GROUPS) {
    const items = groups[g.key].filter((it) => (placeFilter === 'all' || it.place === placeFilter) && (!q || it.name.toLowerCase().includes(q)));
    if (!items.length) continue;
    shown += items.length;
    parts.push(h('section.k-group', h('h2.head-row', h('span.k-group-name', icon(g.icon), g.label), h('small.num', items.length)), h('div.rows', items.map((it) => row(it, g.key)))));
  }
  if (!shown && q) {
    parts.push(emptyState('search', 'No matches', h('button.btn.soft.k-add-query', { type: 'button', onclick: () => openItemSheet({ name: query.trim() }) }, h('span', `Add ${query.trim()}`))));
  } else if (!shown) {
    parts.push(emptyState('fridge', `Nothing in the ${placeLabel(placeFilter).toLowerCase()}`));
  }
  ui.list.replaceChildren(...parts);
  if (kept) ui.list.querySelector(`.k-row[data-id="${kept.id}"][data-group="${kept.group}"] [data-ctl="${kept.ctl}"]`)?.focus({ preventScroll: true });
}

// Rows are rebuilt on every change, so note which row control has focus to put it back.
function focusedControl() {
  const el = document.activeElement;
  const rowEl = el && ui.list.contains(el) ? el.closest('.k-row[data-id]') : null;
  if (!rowEl || !el.dataset.ctl) return null;
  return { id: rowEl.dataset.id, group: rowEl.dataset.group, ctl: el.dataset.ctl };
}

function emptyState(iconName, title, action) {
  return h('div.k-empty', h('span.k-empty-art', icon(iconName)), h('p.k-empty-title', title), action || null);
}

function skeleton() {
  return h('div.k-skeleton', { 'aria-hidden': 'true' }, [0, 1, 2, 3, 4, 5].map((i) =>
    h('div.k-row', h('div', h('i.bone', { style: { width: `${48 + (i * 17) % 30}%`, height: '18px' } }), h('i.bone', { style: { width: '30%', height: '14px', marginTop: '8px' } })), h('i.bone', { style: { width: '120px', height: '40px', borderRadius: '999px' } }))));
}

/* ---------- rows ---------- */

function row(item, group) {
  const showPlace = group === 'useSoon';
  const standing = store.standing(item);
  const unsaved = store.isUnsaved(`count:${item.id}`) || store.isUnsaved(`stock:${item.id}`);
  const sub = h('div.k-sub',
    h('span.k-standing', { class: standing }, icon(STANDING_ICON[standing], 14), standingLabel(standing)),
    showPlace ? h('span.k-place', icon(PLACES.find((p) => p.value === item.place).icon, 14), placeLabel(item.place)) : null,
    unsaved ? h('button.k-unsaved', { type: 'button', dataset: { ctl: 'unsaved' }, onclick: () => { if (!store.retry().ok) toast('Still offline'); } }, icon('refresh', 14), 'Not saved') : null);
  const name = h('button.k-name', { type: 'button', 'aria-label': `Edit ${item.name}`, dataset: { ctl: 'name' }, onclick: () => openItemSheet(item) }, item.name);
  const el = h('div.k-row', { class: item.kind, dataset: { id: item.id, group } }, h('div.k-main', name, sub));
  if (item.kind === 'count') el.append(stepper(item));
  else el.append(h('span.k-level-word', LEVEL_NAME[item.level]), levels(item));
  return el;
}

function stepper(item) {
  const step = (d) => () => { if (d < 0 && item.count <= 0) return; store.changeCount(item.id, d); };
  return h('div.k-step', { role: 'group', 'aria-label': `${item.name} quantity` },
    h('button.k-btn', { type: 'button', 'aria-label': `One less ${item.name}`, 'aria-disabled': item.count <= 0, dataset: { ctl: 'less' }, onclick: step(-1) }, icon('minus')),
    h('span.k-qty', h('b.num', item.count), h('small', unitFor(item))),
    h('button.k-btn', { type: 'button', 'aria-label': `One more ${item.name}`, dataset: { ctl: 'more' }, onclick: step(1) }, icon('plus')));
}

function levels(item) {
  const at = store.levels.findIndex((l) => l.id === item.level);
  return h('div.k-levels',
    h('div.k-meter', { role: 'radiogroup', 'aria-label': `${item.name} amount` },
      store.levels.map((l, i) => h('button.k-seg', {
        type: 'button', role: 'radio', 'aria-checked': i === at, 'aria-label': l.label, title: l.label, class: i <= at ? 'on' : '', dataset: { ctl: `seg${i}` },
        onclick: () => store.setLevel(item.id, l.id),
      }, h('i')))),
    h('button.k-full', { type: 'button', 'aria-label': `${item.name}: plenty`, 'aria-disabled': item.level === 'plenty', dataset: { ctl: 'plenty' }, onclick: () => { if (item.level !== 'plenty') store.setLevel(item.id, 'plenty'); } }, icon('plus', 14), 'Plenty'));
}

/* ---------- add and edit ---------- */

function openItemSheet(seed = {}) {
  const editing = !!seed.id;
  const draft = {
    name: seed.name || '',
    kind: seed.kind || 'count',
    unit: seed.unit || 'pieces',
    place: seed.place || 'fridge',
    useSoon: !!seed.useSoon,
    count: typeof seed.count === 'number' ? seed.count : 1,
  };
  const save = h('button.btn.primary.block', { type: 'button', onclick: submit }, editing ? 'Save' : 'Add');
  const name = h('input.input', { type: 'text', value: draft.name, 'aria-label': 'Name', autocomplete: 'off', maxlength: 60, oninput: () => { draft.name = name.value; check(); } });
  const unit = h('input.input', { type: 'text', value: draft.unit, 'aria-label': 'Unit', autocomplete: 'off', maxlength: 24, oninput: () => { draft.unit = unit.value; showQty(); check(); } });
  const unitField = h('label.field', h('span.label', 'Unit'), unit);
  const qty = h('b.num');
  const qtyUnit = h('small');
  const showQty = () => { qty.textContent = draft.count; qtyUnit.textContent = unitFor({ unit: draft.unit.trim() || 'units', count: draft.count }); less.setAttribute('aria-disabled', draft.count <= 0); };
  const bump = (d) => () => { if (draft.count + d < 0) return; draft.count += d; showQty(); };
  const less = h('button.k-btn', { type: 'button', 'aria-label': 'One less', onclick: bump(-1) }, icon('minus'));
  const qtyField = h('div.field', h('span.label', 'Quantity'),
    h('div.k-step', { role: 'group', 'aria-label': 'Quantity' }, less, h('span.k-qty', qty, qtyUnit), h('button.k-btn', { type: 'button', 'aria-label': 'One more', onclick: bump(1) }, icon('plus'))));
  const pair = h('div.k-pair', unitField, qtyField);
  const kind = segmented({
    options: [{ value: 'count', label: 'Counted' }, { value: 'level', label: 'By level' }], value: draft.kind,
    onchange: (v) => { draft.kind = v; pair.hidden = v !== 'count'; check(); },
  });
  const place = segmented({ options: PLACES.map((p) => ({ value: p.value, label: p.label })), value: draft.place, onchange: (v) => { draft.place = v; } });
  const soon = h('button.k-switch', { type: 'button', role: 'switch', 'aria-checked': draft.useSoon, onclick: () => { draft.useSoon = !draft.useSoon; soon.setAttribute('aria-checked', draft.useSoon); } },
    h('span', icon('clock'), 'Use soon'), h('i.k-knob'));
  pair.hidden = draft.kind !== 'count';
  showQty();

  function check() {
    save.disabled = !draft.name.trim() || (draft.kind === 'count' && !draft.unit.trim());
  }

  const sheet = openSheet({
    title: editing ? 'Edit item' : 'Add an item',
    route: editing ? `add/${seed.id}` : 'add',
    body: [
      h('label.field', h('span.label', 'Name'), name),
      h('div.field', h('span.label', 'Kind'), kind),
      pair,
      h('div.field', h('span.label', 'Place'), place),
      soon,
      save,
      editing ? h('button.btn.quiet.block', { type: 'button', onclick: remove }, icon('trash'), 'Remove') : null,
    ],
  });
  check();
  name.addEventListener('keydown', (e) => { if (e.key === 'Enter' && !save.disabled) submit(); });
  if (!editing) setTimeout(() => name.focus({ preventScroll: true }), 480);

  function submit() {
    const state = store.getState();
    const label = draft.name.trim();
    const isCount = draft.kind === 'count';
    const id = seed.id || `k-new-${Date.now().toString(36)}${state.stock.length}`;
    const result = store.save({ kind: 'stock', key: `stock:${id}`, label }, () => {
      let item = state.stock.find((s) => s.id === id);
      const created = !item;
      if (created) item = { id, need: null };
      const changedKind = !created && item.kind !== draft.kind;
      Object.assign(item, { name: label, kind: draft.kind, place: draft.place, useSoon: draft.useSoon });
      if (changedKind) item.need = null;
      if (isCount) {
        item.unit = draft.unit.trim();
        item.count = draft.count;
        delete item.level;
      } else {
        if (!item.level) item.level = 'some';
        delete item.unit;
        delete item.count;
      }
      if (created) state.stock.push(item);
    });
    if (result.blocked) return toast('Needs a connection');
    sheet.close();
  }

  function remove() {
    const result = store.removeStock(seed.id);
    if (result.blocked) return toast('Needs a connection');
    sheet.close();
    toast(`${seed.name} removed`, { action: { label: 'Undo', onclick: () => store.undoRemove() } });
  }
}

/* ---------- mount ---------- */

export function mount() {
  register('kitchen', () => { openKitchen(); });
  register('add', ([id]) => {
    openKitchen();
    openItemSheet(id ? store.getState().stock.find((s) => s.id === id) : {});
  });
}
