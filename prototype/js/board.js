// The week board (home) and the day page.
import { h, icon, setHero, shell, toast } from './kit.js';
import * as store from './store.js';

const fmt = (n) => Math.round(n).toLocaleString('en-US');
const dateOf = (iso) => new Date(`${iso}T00:00:00Z`).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', timeZone: 'UTC' });
const dayNumber = (iso) => Number(iso.slice(8));
const cap = (s) => s[0].toUpperCase() + s.slice(1);

// Routes carry the state flag along, so moving between screens never restarts the state.
function go(route) {
  const { flag } = store.getState();
  location.hash = `#${route}${flag === 'ready' ? '' : `?state=${flag}`}`;
}

// The day shown under the week: null follows today; a number is a position in the week, kept in the hash as day/<i>.
let picked = null;
const pickedAt = (st) => (picked ?? todayAt(st));

function writeDay(i, mode) {
  const { flag } = store.getState();
  const hash = i == null ? (flag === 'ready' ? '' : `#${flag}`) : `#day/${i}${flag === 'ready' ? '' : `?state=${flag}`}`;
  history[mode](null, '', location.pathname + location.search + hash);
}

// Choosing a column pushes one history entry, so Back returns to today; stepping within the week replaces it.
function pick(i) {
  if (!Number.isInteger(i) || i < 0 || i > 6) return;
  if (i === picked) return;
  if (picked == null) { location.hash = `#day/${i}${store.getState().flag === 'ready' ? '' : `?state=${store.getState().flag}`}`; return; }
  picked = i;
  writeDay(i, 'replaceState');
  render();
}

let lastRoute = '';
function onHash() {
  const route = store.parseHash(location.hash).route;
  const m = /^day\/([0-6])$/.exec(route);
  if (m) picked = Number(m[1]);
  else if (!route && /^day\//.test(lastRoute)) picked = null;
  lastRoute = route;
  render();
  // Closing a pushed page (Back) blanks the route; put the open day back once that has settled.
  setTimeout(() => {
    if (picked != null && !store.parseHash(location.hash).route) { writeDay(picked, 'replaceState'); lastRoute = `day/${picked}`; }
  });
}

// The mock week is stored Monday first. Starting on Sunday shows that week's Sunday up front,
// dated the day before its Monday so the dates keep running.
function weekView(st) {
  const order = st.settings.weekStart === 'sunday' ? [6, 0, 1, 2, 3, 4, 5] : [0, 1, 2, 3, 4, 5, 6];
  return order.map((idx) => {
    const day = st.days[idx];
    if (idx !== 6 || order[0] !== 6) return { idx, day };
    const date = new Date(Date.parse(`${st.days[0].date}T00:00:00Z`) - 864e5).toISOString().slice(0, 10);
    return { idx, day: { ...day, date } };
  });
}
const todayAt = (st) => weekView(st).findIndex((v) => v.idx === st.todayIndex);

// Mean per day over the days reached (today included) that have a plan; days ahead are not shortfalls.
function weekAverage(st) {
  const reached = weekView(st).slice(0, todayAt(st) + 1).filter((v) => v.day.meals.length).map((v) => store.dayTotals(v.idx));
  if (!reached.length) return null;
  const mean = (k) => Math.round(reached.reduce((sum, d) => sum + d[k], 0) / reached.length);
  return { kcal: mean('kcal'), proteinG: mean('proteinG'), fibreG: mean('fibreG'), days: reached.length };
}

// A redraw replaces the controls; put focus back on the one that had it.
function redraw(root, build) {
  const had = root.contains(document.activeElement) && document.activeElement !== root ? document.activeElement : null;
  const keyOf = (el) => `${el.className}|${el.textContent}|${el.getAttribute('aria-label')}`;
  const key = had && keyOf(had);
  build();
  if (!had) return;
  const same = [...root.querySelectorAll('button, a, input, select, textarea, [tabindex]')].find((el) => keyOf(el) === key);
  if (same) same.focus();
}
let seenChanges = 0;
const UPDATED = '14:05';

/* ---------- small pieces ---------- */

const bones = (...widths) => widths.map((w) => h('i.bone', { style: { width: w, height: '14px' } }));

function stat(label, value, target, unit, loading) {
  let body;
  if (loading) body = h('i.bone', { style: { width: '84px', height: '28px' } });
  else if (target == null) body = [h('span.bd-stat-val', value == null ? h('span.dash', '–') : fmt(value)), h('span.bd-stat-of', `${value == null ? '' : `${unit}, `}no target`)];
  else body = [h('span.bd-stat-val', value == null ? h('span.dash', '–') : fmt(value)), h('span.bd-stat-of', `of ${fmt(target)} ${unit}`)];
  return h('div.bd-stat', h('span.bd-stat-label', label), h('div.bd-stat-row', body));
}

function banner(st) {
  const retry = () => {
    const r = store.retry();
    if (!r.ok) toast('Still offline');
  };
  const rows = [
    !st.online && h('div.bd-banner', icon('offline'), h('b', 'Offline'), h('span.bd-banner-note', `Updated ${UPDATED}`)),
    st.unsaved.length > 0 && h('div.bd-banner', h('b', `${st.unsaved.length} not saved`), h('button.btn.small.bd-retry', { type: 'button', onclick: retry }, 'Retry')),
  ].filter(Boolean);
  return rows.length ? h('div.bd-banners', rows) : null;
}

function planButton(st, label) {
  const empty = st.days.filter((d) => !d.meals.length).length;
  if (!empty) return null;
  return h('button.btn.primary.bd-plan', { type: 'button', disabled: !store.canChange('plan'), onclick: () => store.planEmptyDays() },
    icon('calendar'), label || (empty === 7 ? 'Plan the week' : 'Plan the empty days'));
}

const problem = () => h('div.bd-problem', h('h2', 'This week didn’t load'),
  h('button.btn.soft', { type: 'button', onclick: () => store.reloadPlan() }, icon('refresh'), 'Try again'));

/* ---------- header ---------- */

function chart(st, plan) {
  const t = store.targets();
  const week = weekView(st);
  const todayI = todayAt(st);
  const pickI = pickedAt(st);
  const totals = week.map((v) => (v.day.meals.length ? store.dayTotals(v.idx).kcal : null));
  const anyPlanned = totals.some(Boolean);
  const top = Math.min(1.6, Math.max(1, ...totals.map((k) => (k ? k / t.kcal : 0))));
  const cols = week.map(({ day: d }, i) => {
    const changed = d.meals.some((m) => st.changedMeals.includes(m.id));
    const kcal = totals[i];
    let bar = null;
    let p = 0;
    if (plan === true && kcal) { p = Math.min(top, kcal / t.kcal); bar = h('i.bd-bar', { class: i === pickI ? 'pick' : i <= todayI ? 'past' : 'future' }); }
    else if (plan === true && anyPlanned) bar = h('i.bd-bar.stub');
    return h('button.bd-col', { type: 'button', class: i === pickI ? 'pick' : i === todayI ? 'today' : '', style: { '--p': p }, 'aria-label': `${d.weekday} ${dateOf(d.date)}`, 'aria-current': i === pickI ? 'true' : null, onclick: () => (i === picked ? (picked = null, writeDay(null, 'replaceState'), render()) : pick(i)) },
      h('span.bd-plot', kcal && i === pickI && plan === true && h('span.bd-val', fmt(kcal)), bar),
      h('span.bd-wd', d.weekday[0]),
      h('span.bd-dn', { class: changed ? 'changed' : '' }, dayNumber(d.date)));
  });
  return h('div.bd-chart', { style: { '--top': top } },
    h('div.bd-line'),
    h('div.bd-week', cols));
}

function renderHero(st) {
  const plan = st.ready.plan;
  const t = store.targets();
  const avg = plan === true ? weekAverage(st) : null;
  setHero({
    title: 'Week so far',
    sub: plan !== true ? '' : avg ? `${avg.days} of 7 days` : 'No meals',
    figure: avg ? fmt(avg.kcal) : '',
    unit: `of ${fmt(t.kcal)} kcal`,
  });
  redraw(shell.hero.extra, () => shell.hero.extra.replaceChildren(
    chart(st, plan),
    h('div.bd-stats', stat('Protein', avg?.proteinG, t.proteinG, 'g', plan === false), stat('Fibre', avg?.fibreG, t.fibreG, 'g', plan === false))));
}

/* ---------- meals ---------- */

const SLOT_ICON = { breakfast: 'cup', main: 'utensils', other: 'bowl' };

function slotLabel(meal, i) {
  if (meal.slot === 'breakfast') return 'Breakfast';
  // On weekends the main meal is the midday one and the small one is in the evening.
  const midday = (i >= 5) === (meal.slot === 'main');
  return meal.slot === 'main' ? `Main meal · ${midday ? 'midday' : 'evening'}` : midday ? 'Midday' : 'Evening';
}

function mealRow(meal, i, st) {
  const dish = store.dishOf(meal.dish);
  const n = store.mealNutrition(meal);
  const taste = st.taste[meal.dish];
  const changed = st.changedMeals.includes(meal.id);
  const tags = [
    taste && h('span.chip.bd-taste', icon(taste === 'love' ? 'heart' : taste === 'never' ? 'close' : 'check'), cap(taste)),
    dish.newToYou && h('span.chip.accent', icon('leaf'), 'New to you'),
  ].filter(Boolean);
  return h('button.bd-meal', { type: 'button', class: [meal.isMain && 'main', changed && 'changed'].filter(Boolean).join(' '), onclick: () => go(`dish/${meal.dish}`) },
    h('span.bd-meal-ic', icon(SLOT_ICON[meal.slot])),
    h('span.bd-meal-body',
      h('span.bd-meal-slot', slotLabel(meal, i), changed && h('span.chip.accent', 'Changed')),
      h('span.bd-meal-name', dish.name),
      h('span.bd-meal-line', dish.oneLine),
      h('span.bd-meal-meta', h('span', `${n.proteinG} g protein`), h('span', `${n.fibreG} g fibre`)),
      tags.length > 0 && h('span.bd-tags', tags)),
    h('span.bd-meal-kcal', h('b', fmt(n.kcal)), h('small', 'kcal')));
}

function mealSkeleton() {
  return [0, 1, 2].map(() => h('div.bd-meal.skel', h('i.bone.bd-ic-bone'), h('span.bd-meal-body', bones('40%', '85%', '70%'))));
}

function meals(idx, st) {
  if (st.ready.plan === false) return h('div.bd-meals', mealSkeleton());
  return h('div.bd-meals', st.days[idx].meals.map((m) => mealRow(m, idx, st)));
}

/* ---------- home sheet ---------- */

function door(name, ic, route, body) {
  return h('button.bd-door', { type: 'button', onclick: () => go(route) }, h('span.bd-door-head', icon(ic), name), body);
}

function shopDoor(st) {
  if (!st.ready.shop) return door('Shopping', 'cart', 'shop', h('div.bd-door-body', h('i.bone', { style: { width: '60%', height: '30px' } }), h('i.bone', { style: { width: '100%', height: '8px' } })));
  const { done, total } = store.shopProgress();
  if (!total) return door('Shopping', 'cart', 'shop', h('div.bd-door-body', h('span.bd-door-none', 'Nothing to buy')));
  return door('Shopping', 'cart', 'shop', h('div.bd-door-body',
    h('div.bd-door-val', h('b', done), ` of ${total}`),
    h('div.track', h('i', { style: { width: `${(done / total) * 100}%` } }))));
}

function kitchenDoor(st) {
  if (!st.ready.stock) return door('Kitchen', 'fridge', 'kitchen', h('div.bd-door-body', h('i.bone', { style: { width: '60%', height: '30px' } }), h('i.bone', { style: { width: '80%', height: '14px' } })));
  if (!st.stock.length) return door('Kitchen', 'fridge', 'kitchen', h('div.bd-door-body', h('span.bd-door-none', 'No items')));
  return door('Kitchen', 'fridge', 'kitchen', h('div.bd-door-body',
    h('div.bd-door-val', h('b', store.missingCount()), ' to buy'),
    h('div.bd-door-sub', `${store.stockGroups().useSoon.length} to use soon`)));
}

function strip(st) {
  const view = weekView(st);
  const i = pickedAt(st);
  const d = view[i].day;
  const step = (by) => h('button.bd-step', { type: 'button', 'aria-label': by < 0 ? 'Previous day' : 'Next day', disabled: i + by < 0 || i + by > 6, onclick: () => pick(i + by) }, icon(by < 0 ? 'back' : 'forward'));
  const todayI = todayAt(st);
  return h('div.bd-strip', step(-1),
    h('div.bd-strip-day', h('b', i === todayI ? 'Today' : d.weekday), h('small', dateOf(d.date))), step(1));
}

function noMeals(st, label, firstRun) {
  return h('div.bd-problem', h('h2', 'No meals'), planButton(st, label),
    firstRun && h('button.btn.soft', { type: 'button', onclick: () => go('add') }, icon('plus'), 'Add what you have'));
}

function totalRow(label, value, target, unit) {
  const diff = target == null ? null : value - target;
  const full = Math.max(value, target || 0);
  return h('div.bd-tot',
    h('div.bd-tot-head', h('span.label', label), h('span.bd-tot-val', h('b', fmt(value)), target == null ? ` ${unit}` : ` of ${fmt(target)} ${unit}`)),
    target == null
      ? h('div.bd-tot-note', 'Target not set')
      : [h('div.track', h('i', { class: diff > 0 ? 'over' : '', style: { width: `${(value / full) * 100}%`, '--at': `${(target / full) * 100}%` } })),
        h('div.bd-tot-note', diff === 0 ? 'On target' : `${fmt(Math.abs(diff))} ${diff > 0 ? 'over' : 'under'}`)]);
}

function renderSheet(st) {
  const plan = st.ready.plan;
  const i = pickedAt(st);
  const { idx, day } = weekView(st)[i];
  const parts = [banner(st), h('div.bd-doors', shopDoor(st), kitchenDoor(st))];
  if (plan === 'error') parts.push(problem());
  else if (plan === false) parts.push(meals(idx, st));
  else {
    const anyPlanned = st.days.some((d) => d.meals.length);
    const anyEmpty = st.days.some((d) => !d.meals.length);
    if (anyPlanned && anyEmpty && day.meals.length) parts.push(h('div.bd-offers', planButton(st)));
    parts.push(strip(st));
    if (!day.meals.length) parts.push(noMeals(st, anyPlanned ? undefined : 'Plan the week', !anyPlanned));
    else {
      parts.push(meals(idx, st));
      if (picked != null) {
        const t = store.targets();
        const tot = store.dayTotals(idx);
        parts.push(h('div.bd-totals', totalRow('Calories', tot.kcal, t.kcal, 'kcal'), totalRow('Protein', tot.proteinG, t.proteinG, 'g'), totalRow('Fibre', tot.fibreG, t.fibreG, 'g')),
          h('button.bd-link', { type: 'button', onclick: () => go(`vitamins/${idx}`) }, icon('sliders'), h('span', 'Vitamins and minerals'), icon('forward')));
      }
    }
  }
  redraw(shell.sheet, () => shell.sheet.replaceChildren(...parts.filter(Boolean)));
}

/* ---------- mount ---------- */

function render() {
  const st = store.getState();
  renderHero(st);
  renderSheet(st);
  if (st.changedMeals.length > seenChanges) {
    toast('Plan updated', { action: { label: 'Got it', onclick: () => store.clearChanged() } });
  }
  seenChanges = st.changedMeals.length;
}

export function mount() {
  addEventListener('hashchange', onHash);
  store.subscribe(render);
  onHash();
}
