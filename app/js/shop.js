// Shopping page: three lists, viewed one, several or all together, with ticking.
import { h, icon, push, register, toast } from './kit.js';
import * as store from './store.js';

const picked = new Set(); // list ids in view; empty means "not chosen yet", which shows all
let page = null;
let stopListening = null;
let justTicked = null;
const SHORT = { market: 'Market', delivery: 'Delivery', topup: 'Top-up' };

const selection = () => {
  const ids = store.getState().lists.map((l) => l.id);
  return picked.size ? ids.filter((id) => picked.has(id)) : ids;
};

function choose(id) {
  const ids = store.getState().lists.map((l) => l.id);
  const now = selection();
  picked.clear();
  if (now.length === ids.length) picked.add(id); // from "all", a tap narrows to that list
  else {
    const next = now.includes(id) ? now.filter((x) => x !== id) : [...now, id];
    (next.length ? next : now).forEach((x) => picked.add(x));
  }
  render();
}

function chooseAll() {
  picked.clear();
  render();
}

function tick(item) {
  justTicked = item.id; // read by the render the toggle triggers, which then clears it
  const result = store.toggleTick(item.id);
  if (result.blocked) justTicked = null;
}

function retry() {
  const result = store.retry();
  toast(result.ok ? `${result.saved} saved` : 'Still offline');
}

const figureOf = (done, total) => h('div.shop-figure',
  h('span.shop-fig', { 'aria-hidden': 'true' }, String(done)),
  h('span.shop-of', { 'aria-hidden': 'true' }, `of ${total}`),
  h('span.sr', `${done} of ${total} ticked`));

const bar = (done, total) => h('div.track', h('i', { style: { width: total ? `${(done / total) * 100}%` : '0%' } }));

function listChip(list, on) {
  const { done, total } = store.shopProgress([list.id]);
  return h('button.shop-chip', {
    type: 'button', 'aria-pressed': String(on), class: on ? 'on' : '',
    dataset: { list: list.id }, onclick: () => choose(list.id),
  },
  h('span.shop-chip-day', list.day, on && icon('check', 14)),
  h('span.shop-chip-name', SHORT[list.id]),
  h('span.shop-chip-n.num', `${done} of ${total}`),
  bar(done, total));
}

function itemRow(item, lists, tagged) {
  const state = store.getState();
  const list = lists.find((l) => l.id === item.list);
  const unsaved = store.isUnsaved(`tick:${item.id}`);
  const needs = item.needs.slice(0, 4).map((n) =>
    h('li', h('span.shop-need-dish', store.dishOf(n.dish).name), h('b', state.days[n.day].short)));
  return h('li.shop-row', { class: item.done ? 'done' : '' },
    h('button.shop-item', {
      type: 'button', role: 'checkbox', 'aria-checked': String(item.done), dataset: { id: item.id },
      onclick: () => tick(item),
    },
    h('span.shop-box', { class: justTicked === item.id ? 'shop-box-pop' : '' }, item.done && icon('check', 18)),
    h('span.shop-main',
      h('span.shop-name', item.name),
      h('ul.shop-needs', needs),
      (tagged || unsaved) && h('span.shop-tags',
        tagged && h('span.shop-tag', `${SHORT[list.id]} · ${list.day}`),
        unsaved && h('span.shop-unsaved', icon('alert', 14), 'Not saved'))),
    h('span.shop-qty.num', `${item.qty.toLocaleString('en')} ${item.unit}`)));
}

function banner() {
  const state = store.getState();
  const count = state.unsaved.length;
  if (state.online && !count) return null;
  return h('div.shop-banner',
    h('span.shop-banner-text',
      !state.online && h('span.shop-banner-flag', icon('offline', 18), 'Offline'),
      count > 0 && h('span', `${count} not saved`)),
    count > 0 && h('button.btn.soft.small', { type: 'button', onclick: retry }, icon('refresh', 16), 'Retry'));
}

function skeleton() {
  return h('div.shop-skeleton', { 'aria-busy': 'true', 'aria-label': 'Loading' },
    h('i.bone.sk-fig'), h('i.bone.sk-bar'),
    h('div.shop-chips', [0, 1, 2].map(() => h('i.bone.sk-chip'))),
    [0, 1, 2, 3, 4].map(() => h('div.sk-row', h('i.bone.sk-box'), h('div', h('i.bone.sk-l1'), h('i.bone.sk-l2')))));
}

function empty(label) {
  return h('div.shop-empty',
    h('span.shop-empty-mark', icon('cart', 36)),
    h('p.shop-empty-label', label));
}

function render() {
  if (!page) return;
  const focus = document.activeElement?.dataset?.id;
  const state = store.getState();
  const body = page.body;
  if (!state.ready.shop) {
    body.replaceChildren(skeleton());
    return;
  }
  const ids = selection();
  const all = ids.length === state.lists.length;
  const items = state.shop.filter((s) => ids.includes(s.list)).sort((a, b) => a.done - b.done); // stable: ticked sink below pending
  const { done, total } = store.shopProgress(ids);
  const lists = state.lists;

  body.replaceChildren(...[
    banner(),
    h('div.shop-summary', figureOf(done, total), bar(done, total)),
    h('div.shop-pick',
      h('div.shop-pick-head',
        h('span.label', 'Lists'),
        h('button.shop-all', { type: 'button', 'aria-pressed': String(all), onclick: chooseAll }, all && icon('check', 14), 'All')),
      h('div.shop-chips', lists.map((l) => listChip(l, ids.includes(l.id))))),
    items.length
      ? h('ul.shop-list', items.map((item) => itemRow(item, lists, ids.length > 1)))
      : empty(state.shop.length ? 'Nothing on this list' : 'Nothing to buy'),
  ].filter(Boolean));

  justTicked = null;
  if (focus) body.querySelector(`[data-id="${focus}"]`)?.focus({ preventScroll: true });
}

export function openShop() {
  if (page) return page;
  page = push({
    title: 'Shopping', route: 'shop',
    onClose: () => { stopListening?.(); stopListening = null; page = null; },
  });
  stopListening = store.subscribe(render);
  render();
  return page;
}

export function mount() {
  register('shop', openShop);
}
