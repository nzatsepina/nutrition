// The week board (home) and the day page.
import { h, icon, leavePages, setHero, shell, toast, topRoute } from './kit.js';
import { WEEKDAYS } from './data.js';
import * as store from './store.js';

const fmt = (n) => Math.round(n).toLocaleString('en-US');
const dateOf = (iso) => new Date(`${iso}T00:00:00Z`).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', timeZone: 'UTC' });
const dayNumber = (iso) => Number(iso.slice(8));
const cap = (s) => s[0].toUpperCase() + s.slice(1);
const isWeekend = (iso) => [0, 6].includes(new Date(iso).getUTCDay());

// Routes carry the state flag along, so moving between screens never restarts the state.
const hashOf = (route) => {
  const { flag } = store.getState();
  if (flag === 'ready') return route ? `#${route}` : '';
  return route ? `#${route}?state=${flag}` : `#${flag}`;
};
const go = (route) => { location.hash = hashOf(route); };
const writeHash = (route) => history.replaceState(null, '', location.pathname + location.search + hashOf(route));

/* ---------- the week and day shown ---------- */

// picked is the date the address names; null follows today.
let picked = null;
let weekShown = 0; // weeks from this one, while no day is picked

function pickedDate() {
  if (picked == null) return null;
  return Number.isNaN(Date.parse(picked)) ? null : picked;
}

function view() {
  const thisWeek = store.week(0);
  // Before the first answer there are only the weekdays to draw.
  if (!thisWeek) {
    const blank = WEEKDAYS.map((weekday) => ({ date: '', weekday, meals: [] }));
    return { offset: 0, days: blank, day: blank[0], picked: null };
  }
  let date = pickedDate();
  let offset = date ? Math.floor((Date.parse(date) - Date.parse(thisWeek[0].date)) / (7 * 864e5)) : weekShown;
  let days = store.week(offset);
  if (!days || (date && !days.some((d) => d.date === date))) {
    [date, offset, days] = [null, 0, thisWeek];
  }
  const day = days.find((d) => d.date === (date ?? store.today())) ?? days[0];
  return { offset, days, day, picked: date };
}

// Choosing a day pushes one history entry, so Back returns to today; moving on from it replaces that entry.
function pick(date) {
  if (picked == null) { go(`day/${date}`); return; }
  picked = date;
  writeHash(`day/${date}`);
  render();
}

function unpick(offset) {
  picked = null;
  weekShown = offset;
  lastRoute = '';
  writeHash('');
  render();
}

let lastRoute = '';
function onHash() {
  const route = store.parseHash(location.hash).route;
  const m = /^day\/(\d{4}-\d\d-\d\d)$/.exec(route);
  if (m) picked = m[1];
  else if (!route && lastRoute.startsWith('day/')) { picked = null; weekShown = 0; }
  lastRoute = route;
  render();
  // Closing a pushed page (Back) blanks the route; put the open day back once that has settled.
  setTimeout(() => {
    if (picked != null && !store.parseHash(location.hash).route) { writeHash(`day/${picked}`); lastRoute = `day/${picked}`; }
  });
}

/* ---------- drawing only what changed ---------- */

const drawn = new Map();
// The node built for these values, the same one for as long as they stay the same.
function part(name, values, build) {
  const key = JSON.stringify(values);
  const had = drawn.get(name);
  if (had?.key === key) return had.node;
  const node = build();
  drawn.set(name, { key, node });
  return node;
}

// Leaves what is already in place untouched, so it keeps focus, scroll and animations.
function place(parent, nodes) {
  for (const child of [...parent.children]) if (!nodes.includes(child)) child.remove();
  nodes.forEach((node, i) => {
    if (parent.children[i] !== node) parent.insertBefore(node, parent.children[i] ?? null);
  });
}

/* ---------- figures ---------- */

const NUTRIENTS = ['kcal', 'proteinG', 'fibreG'];

// A day's totals for one portion of each meal; null where no dish on it gives the figure.
function totals(day) {
  const sum = store.dayTotals(day.date);
  const known = day.meals.map((m) => store.mealNutrition(m));
  return Object.fromEntries(NUTRIENTS.map((k) => [k, known.some((n) => n[k] != null) ? sum[k] : null]));
}

// Mean per day over the days reached (today included) that have a plan; days still to come are not
// shortfalls. A week that is wholly ahead has only its plan to go by.
function weekAverage(days) {
  const ahead = days[0].date > store.today();
  const counted = days.filter((d) => d.meals.length && (ahead || d.date <= store.today())).map(totals);
  if (!counted.length) return null;
  const mean = (k) => {
    const values = counted.map((t) => t[k]).filter((v) => v != null);
    return values.length ? Math.round(values.reduce((a, b) => a + b, 0) / values.length) : null;
  };
  return { ...Object.fromEntries(NUTRIENTS.map((k) => [k, mean(k)])), days: counted.length };
}

/* ---------- header ---------- */

function stat(label, value, target, unit, loading) {
  return part(`stat:${label}`, [value, target, loading], () => {
    let body;
    if (loading) body = h('i.bone', { style: { width: '84px', height: '28px' } });
    else {
      const figure = h('span.bd-stat-val', value == null ? h('span.dash', '–') : fmt(value));
      const of = target != null ? `of ${fmt(target)} ${unit}` : `${value == null ? '' : `${unit}, `}no target`;
      body = [figure, h('span.bd-stat-of', of)];
    }
    return h('div.bd-stat', h('span.bd-stat-label', label), h('div.bd-stat-row', body));
  });
}

let chart = null;
let stats = null;

function buildChart() {
  const cols = WEEKDAYS.map(() => {
    const col = { date: '', key: '', bar: null, value: h('span.bd-val'), wd: h('span.bd-wd'), dn: h('span.bd-dn') };
    col.plot = h('span.bd-plot');
    col.el = h('button.bd-col', { type: 'button', onclick: () => {
      if (!col.date) return;
      const { date } = col;
      const covered = !!topRoute();
      leavePages(() => {
        const v = view();
        if (date === v.picked && !covered) unpick(v.offset);
        else pick(date);
      });
    } }, col.plot, col.wd, col.dn);
    return col;
  });
  const line = h('div.bd-line');
  return { cols, line, top: null, el: h('div.bd-chart', line, h('div.bd-week', cols.map((c) => c.el))) };
}

// The columns stay the same elements, so that a bar grows from the height it had.
function drawColumn(col, c) {
  col.date = c.date;
  const key = JSON.stringify(c);
  if (col.key === key) return;
  col.key = key;
  col.el.className = `bd-col${c.shown ? ' pick' : c.today ? ' today' : ''}`;
  col.el.style.setProperty('--p', c.p);
  col.el.setAttribute('aria-label', c.date ? `${c.weekday} ${dateOf(c.date)}` : c.weekday);
  if (c.shown) col.el.setAttribute('aria-current', 'true');
  else col.el.removeAttribute('aria-current');
  if (c.bar && !col.bar) col.bar = h('i');
  if (col.bar) col.bar.className = `bd-bar ${c.bar}`;
  col.value.textContent = c.value;
  place(col.plot, [c.value && col.value, c.bar && col.bar].filter(Boolean));
  col.wd.textContent = c.weekday[0];
  col.dn.className = `bd-dn${c.changed ? ' changed' : ''}`;
  col.dn.textContent = c.date ? dayNumber(c.date) : '';
}

function drawChart(st, v, target) {
  chart ??= buildChart();
  const ready = st.ready.plan === true;
  const kcal = v.days.map((d) => (d.meals.length ? totals(d).kcal : null));
  const planned = kcal.some(Boolean);
  // With no target the bars are measured against the fullest day.
  const scale = target ?? Math.max(1, ...kcal);
  const top = target ? Math.min(1.6, Math.max(1, ...kcal.map((k) => k / target))) : 1;
  if (chart.top !== top) chart.el.style.setProperty('--top', (chart.top = top));
  chart.line.hidden = !target;
  v.days.forEach((d, i) => {
    const shown = d === v.day;
    const full = ready && !!kcal[i];
    drawColumn(chart.cols[i], {
      date: d.date,
      weekday: d.weekday,
      shown,
      today: !!d.date && d.date === store.today(),
      changed: d.meals.some((m) => st.changedMeals.includes(m.id)),
      p: full ? Math.min(top, kcal[i] / scale) : 0,
      bar: full ? (shown ? 'pick' : d.date <= store.today() ? 'past' : 'future') : ready && planned ? 'stub' : '',
      value: full && shown ? fmt(kcal[i]) : '',
    });
  });
  return chart.el;
}

function weekButton(offset) {
  const to = offset === 0 ? 1 : 0;
  if (!store.week(to)) return null;
  return h('button.bd-weekstep', { type: 'button', dataset: { f: 'week' }, 'aria-label': to ? 'Next week' : 'This week', onclick: () => leavePages(() => unpick(to)) },
    icon(to > offset ? 'forward' : 'back'));
}

function renderHero(st, v) {
  const plan = st.ready.plan;
  const t = store.targets();
  const avg = plan === true ? weekAverage(v.days) : null;
  const title = v.offset === 0 ? 'Week so far' : v.offset === 1 ? 'Next week' : `Week of ${dateOf(v.days[0].date)}`;
  const sub = plan !== true ? '' : avg ? `${avg.days} of 7 days` : 'No meals';
  const figure = avg?.kcal == null ? '' : fmt(avg.kcal);
  const unit = t.kcal == null ? (figure ? 'kcal' : '') : `of ${fmt(t.kcal)} kcal`;
  const arrow = plan === true && !!store.week(v.offset === 0 ? 1 : 0);
  // Built only to be handed to setHero: the header's text is replaced only when it differs.
  part('hero', [title, sub, figure, unit, v.offset, arrow], () => {
    setHero({ title, sub: h('span', sub, arrow && weekButton(v.offset)), figure, unit });
    return null;
  });
  stats ??= h('div.bd-stats');
  place(stats, [stat('Protein', avg?.proteinG, t.proteinG, 'g', plan === false), stat('Fibre', avg?.fibreG, t.fibreG, 'g', plan === false)]);
  place(shell.hero.extra, [drawChart(st, v, t.kcal), stats]);
}

/* ---------- notices ---------- */

// The time of day, or the date for what was not heard today.
function clock(at) {
  const then = new Date(at);
  return then.toDateString() === new Date().toDateString()
    ? then.toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' })
    : then.toLocaleDateString('en-GB', { day: 'numeric', month: 'short' });
}

// It floats over the edge of the sheet, so that nothing under it moves when it comes or goes.
function banner(st) {
  const count = st.unsaved.length;
  if (st.online && !count) return null;
  const node = part('banner', [], () => {
    const retry = () => {
      if (!store.retry().ok) toast('Still offline');
    };
    return h('div.bd-banners', h('div.bar-notice', { role: 'status' },
      h('span'), h('button.btn.small.soft', { type: 'button', dataset: { f: 'retry' }, onclick: retry }, 'Retry')));
  });
  // Changed in place: a press on Retry is lost if the button is replaced.
  const [says, again] = node.firstChild.children;
  says.textContent = [!st.online && 'Offline', !st.online && st.heard && `Updated ${clock(st.heard)}`, count > 0 && `${count} not saved`].filter(Boolean).join(' · ');
  again.hidden = !count;
  return node;
}

// The days of the week shown that the button fills: empty, and neither past nor beyond what is loaded.
const toPlan = (days) => days
  .filter((d) => !d.meals.length && d.date >= store.today() && d.date <= store.getState().snapshot.daysTo)
  .map((d) => d.date);

function planButton(dates, label) {
  if (!dates.length) return null;
  return h('button.btn.primary.bd-plan', {
    type: 'button', dataset: { f: 'plan' }, disabled: !store.canChange('plan'),
    onclick: () => store.send('plan.fill', { dates }, { label: 'The plan' }),
  }, icon('calendar'), label || (dates.length === 7 ? 'Plan the week' : 'Plan the empty days'));
}

const problem = () => part('problem', [], () => h('div.bd-problem', h('h2', 'This week didn’t load'),
  h('button.btn.soft', { type: 'button', dataset: { f: 'reload' }, onclick: () => store.reload() }, icon('refresh'), 'Try again')));

/* ---------- meals ---------- */

const SLOT_ICON = { breakfast: 'cup', main: 'utensils', other: 'bowl' };

function slotLabel(meal, date) {
  if (meal.slot === 'breakfast') return 'Breakfast';
  // On weekends the main meal is the midday one and the small one is in the evening.
  const midday = isWeekend(date) === (meal.slot === 'main');
  return meal.slot === 'main' ? `Main meal · ${midday ? 'midday' : 'evening'}` : midday ? 'Midday' : 'Evening';
}

function mealRow(meal, date, st) {
  const dish = store.dishOf(meal.dish);
  const n = store.mealNutrition(meal);
  const taste = st.snapshot.taste.find((t) => t.dish === meal.dish)?.mark;
  const changed = st.changedMeals.includes(meal.id);
  const label = slotLabel(meal, date);
  const values = [meal.dish, label, dish?.name, dish?.oneLine, dish?.newToYou, n.kcal, n.proteinG, n.fibreG, taste, changed];
  return part(meal.id, values, () => {
    const tags = [
      taste && h('span.chip.bd-taste', icon(taste === 'love' ? 'heart' : taste === 'never' ? 'close' : 'check'), cap(taste)),
      dish?.newToYou && h('span.chip.accent', icon('leaf'), 'New to you'),
    ].filter(Boolean);
    const meta = [n.proteinG != null && h('span', `${n.proteinG} g protein`), n.fibreG != null && h('span', `${n.fibreG} g fibre`)].filter(Boolean);
    return h('button.bd-meal', { type: 'button', dataset: { f: meal.id }, class: [meal.isMain && 'main', changed && 'changed'].filter(Boolean).join(' '), onclick: () => go(`dish/${meal.dish}`) },
      h('span.bd-meal-ic', icon(SLOT_ICON[meal.slot])),
      h('span.bd-meal-body',
        h('span.bd-meal-slot', label, changed && h('span.chip.accent', 'Changed')),
        h('span.bd-meal-name', dish?.name),
        h('span.bd-meal-line', dish?.oneLine),
        meta.length > 0 && h('span.bd-meal-meta', meta),
        tags.length > 0 && h('span.bd-tags', tags)),
      n.kcal != null && h('span.bd-meal-kcal', h('b', fmt(n.kcal)), h('small', 'kcal')));
  });
}

const bones = (...widths) => widths.map((w) => h('i.bone', { style: { width: w, height: '14px' } }));
const mealSkeletons = () => [0, 1, 2].map((i) => part(`skeleton:${i}`, [], () =>
  h('div.bd-meal.skel', h('i.bone.bd-ic-bone'), h('span.bd-meal-body', bones('40%', '85%', '70%')))));

function meals(rows) {
  const box = part('meals', [], () => h('div.bd-meals'));
  place(box, rows);
  return box;
}

/* ---------- home sheet ---------- */

function door(name, label, ic, route, values, body) {
  return part(name, values, () => h('button.bd-door', { type: 'button', dataset: { f: name }, onclick: () => go(route) },
    h('span.bd-door-head', icon(ic), label), h('div.bd-door-body', body())));
}

const bar = (width, height) => h('i.bone', { style: { width, height } });
// The plan says whether the first load failed: nothing else does.
const notLoaded = () => h('span.bd-door-none', 'Did not load');

function shopDoor(st) {
  const ready = st.ready.shop;
  const { done, total } = store.shopProgress();
  const failed = !ready && st.ready.plan === 'error';
  return door('shop', 'Shopping', 'cart', 'shop', [ready, failed, done, total], () => {
    if (failed) return notLoaded();
    if (!ready) return [bar('60%', '30px'), bar('100%', '8px')];
    if (!total) return h('span.bd-door-none', 'Nothing to buy');
    return [h('div.bd-door-val', h('b', done), ` of ${total}`), h('div.track', h('i', { style: { width: `${(done / total) * 100}%` } }))];
  });
}

function kitchenDoor(st) {
  const ready = st.ready.stock;
  const items = st.snapshot.kitchen.length;
  const missing = store.missingCount();
  const soon = store.kitchenGroups().useSoon.length;
  const failed = !ready && st.ready.plan === 'error';
  return door('kitchen', 'Kitchen', 'fridge', 'kitchen', [ready, failed, !items, missing, soon], () => {
    if (failed) return notLoaded();
    if (!ready) return [bar('60%', '30px'), bar('80%', '14px')];
    if (!items) return h('span.bd-door-none', 'No items');
    return [h('div.bd-door-val', h('b', missing), ' to buy'), h('div.bd-door-sub', `${soon} to use soon`)];
  });
}

const dishesRow = () => part('dishes', [], () => h('button.bd-link', { type: 'button', dataset: { f: 'dishes' }, onclick: () => go('dishes') },
  icon('utensils'), h('span', 'Dishes'), icon('forward')));

function strip(v) {
  const { days, day } = v;
  const i = days.indexOf(day);
  const isToday = day.date === store.today();
  return part('strip', [day.date, days[0].date, isToday], () => {
    const step = (by) => h('button.bd-step', {
      type: 'button', dataset: { f: by < 0 ? 'prev' : 'next' }, 'aria-label': by < 0 ? 'Previous day' : 'Next day',
      disabled: !days[i + by], onclick: () => pick(days[i + by].date),
    }, icon(by < 0 ? 'back' : 'forward'));
    return h('div.bd-strip', step(-1), h('div.bd-strip-day', h('b', isToday ? 'Today' : day.weekday), h('small', dateOf(day.date))), step(1));
  });
}

function noMeals(dates, label, firstRun) {
  return part('none', [dates, label, firstRun, store.canChange('plan')], () => h('div.bd-problem', h('h2', 'No meals'), planButton(dates, label),
    firstRun && h('button.btn.soft', { type: 'button', dataset: { f: 'add' }, onclick: () => go('add') }, icon('plus'), 'Add what you have')));
}

function totalRow(label, value, target, unit) {
  const diff = target == null || value == null ? null : value - target;
  const full = Math.max(value, target || 0);
  return h('div.bd-tot',
    h('div.bd-tot-head', h('span.label', label), h('span.bd-tot-val', h('b', value == null ? '–' : fmt(value)), target == null ? ` ${unit}` : ` of ${fmt(target)} ${unit}`)),
    target == null
      ? h('div.bd-tot-note', 'Target not set')
      : diff != null && [h('div.track', h('i', { class: diff > 0 ? 'over' : '', style: { width: `${(value / full) * 100}%`, '--at': `${(target / full) * 100}%` } })),
        h('div.bd-tot-note', diff === 0 ? 'On target' : `${fmt(Math.abs(diff))} ${diff > 0 ? 'over' : 'under'}`)]);
}

function dayFigures(day) {
  const t = store.targets();
  const tot = totals(day);
  return [
    part('totals', [tot, t], () => h('div.bd-totals', totalRow('Calories', tot.kcal, t.kcal, 'kcal'), totalRow('Protein', tot.proteinG, t.proteinG, 'g'), totalRow('Fibre', tot.fibreG, t.fibreG, 'g'))),
    part('vitamins', [day.date], () => h('button.bd-link', { type: 'button', dataset: { f: 'vitamins' }, onclick: () => go(`vitamins/${day.date}`) },
      icon('sliders'), h('span', 'Vitamins and minerals'), icon('forward'))),
  ];
}

function renderSheet(st, v) {
  const plan = st.ready.plan;
  const { days, day } = v;
  const doors = part('doors', [], () => h('div.bd-doors'));
  place(doors, [shopDoor(st), kitchenDoor(st)]);
  const parts = [banner(st), doors, dishesRow()];
  if (plan === 'error') parts.push(problem());
  else if (plan === false) parts.push(meals(mealSkeletons()));
  else {
    const anyPlanned = days.some((d) => d.meals.length);
    const dates = toPlan(days);
    if (anyPlanned && day.meals.length) {
      parts.push(part('offers', [dates, store.canChange('plan')], () => (dates.length ? h('div.bd-offers', planButton(dates)) : null)));
    }
    parts.push(strip(v));
    if (!day.meals.length) parts.push(noMeals(dates, anyPlanned ? undefined : 'Plan the week', !anyPlanned && v.offset === 0));
    else {
      parts.push(meals(day.meals.map((m) => mealRow(m, day.date, st))));
      if (v.picked) parts.push(...dayFigures(day));
    }
  }
  place(shell.sheet, parts.filter(Boolean));
}

/* ---------- a change the server refused ---------- */

// The meal as it is spoken of: "Friday’s dinner".
function mealName(date, slot) {
  const word = slot === 'breakfast' ? 'breakfast' : isWeekend(date) === (slot === 'main') ? 'lunch' : 'dinner';
  const ahead = (Date.parse(date) - Date.parse(store.today())) / 864e5;
  if (ahead === 0) return `today’s ${word}`;
  return ahead > 0 && ahead < 7 ? `${store.dayOf(date).weekday}’s ${word}` : `the ${word} on ${dateOf(date)}`;
}

function refusedBecause(code, type, { date, slot }) {
  if (code === 'given-up') return 'it could not be sent';
  if (type === 'plan.fill' && code === 'invalid') return 'those days have passed';
  const why = {
    changed: () => `somebody changed ${mealName(date, slot)} first`,
    'not-found': () => 'that dish is gone',
    invalid: () => 'that day can no longer be changed',
  }[code];
  return why ? why() : 'the server would not take it';
}

/* ---------- mount ---------- */

// As long as a message stays, with a button or without.
const SAID_MS = 5000;
let seenChanges = 0;
let saying = 0; // runs while a refusal is on screen, which other news must not cover
let owesUpdated = false;

function sayUpdated() {
  owesUpdated = !!saying;
  if (!saying) toast('Plan updated', { action: { label: 'Got it', onclick: () => store.clearChanged() }, news: true });
}

function refused({ code, type, args, message }) {
  clearTimeout(saying);
  saying = setTimeout(() => {
    saying = 0;
    if (owesUpdated && store.getState().changedMeals.length) sayUpdated();
  }, SAID_MS);
  if (code === 'no-dishes') toast('No dishes to plan with', { action: { label: 'Dishes', onclick: () => go('dishes') }, refusal: true });
  else if (type === 'meal.put' || type === 'plan.fill') toast(`${message}: ${refusedBecause(code, type, args)}`, { duration: SAID_MS, refusal: true });
}

function render() {
  const st = store.getState();
  const v = view();
  const focused = document.activeElement;
  const roots = [shell.hero.sub, shell.hero.extra, shell.sheet];
  const had = roots.some((r) => r.contains(focused)) ? focused.dataset.f : null;
  renderHero(st, v);
  renderSheet(st, v);
  // A control that was rebuilt takes the focus of the one it replaces.
  if (had && !focused.isConnected) {
    roots.map((r) => r.querySelector(`[data-f="${had}"]`)).find(Boolean)?.focus({ preventScroll: true });
  }
  if (st.changedMeals.length > seenChanges) sayUpdated();
  seenChanges = st.changedMeals.length;
}

export function mount() {
  addEventListener('hashchange', onHash);
  store.subscribe(render);
  // The general notice has just said the plan was not saved; this says why, in its place.
  store.onNotice((notice) => { if (notice.kind === 'refused') refused(notice); });
  onHash();
}
