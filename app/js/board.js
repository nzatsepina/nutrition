// The week board (home) and the day page.
import { h, icon, leavePages, setHero, shell, toast, topRoute } from './kit.js';
import { WEEKDAYS } from './data.js';
import * as store from './store.js';
import { openExtra, openMeal, plainTick } from './eaten.js';

const fmt = (n) => Math.round(n).toLocaleString('en-US');
const dateOf = (iso) => new Date(`${iso}T00:00:00Z`).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', timeZone: 'UTC' });
const dayNumber = (iso) => Number(iso.slice(8));
const cap = (s) => s[0].toUpperCase() + s.slice(1);
const addDays = (iso, n) => new Date(Date.parse(iso) + n * 864e5).toISOString().slice(0, 10);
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
  if (col.bar) {
    col.bar.className = `bd-bar ${c.bar}`;
    col.bar.style.setProperty('--eat', c.eat);
  }
  col.value.textContent = c.value;
  place(col.plot, [c.value && col.value, c.bar && col.bar].filter(Boolean));
  col.wd.textContent = c.weekday[0];
  col.dn.className = `bd-dn${c.changed ? ' changed' : ''}`;
  col.dn.textContent = c.date ? dayNumber(c.date) : '';
}

function drawChart(st, v, target) {
  chart ??= buildChart();
  const ready = st.ready.plan === true;
  const days = v.days.map((d) => (ready && d.date ? store.eatenDay(d.date) : null));
  const kcal = days.map((d) => d?.total.kcal ?? null);
  // A day wholly skipped still stands as high as it was planned, with nothing in it.
  const height = kcal.map((k, i) => (k === 0 ? days[i].planned.kcal : k));
  const planned = height.some(Boolean);
  // With no target the bars are measured against the fullest day.
  const scale = target ?? Math.max(1, ...height);
  const top = target ? Math.min(1.6, Math.max(1, ...height.map((k) => k / target))) : 1;
  if (chart.top !== top) chart.el.style.setProperty('--top', (chart.top = top));
  chart.line.hidden = !target;
  v.days.forEach((d, i) => {
    const shown = d === v.day;
    const full = !!height[i];
    drawColumn(chart.cols[i], {
      date: d.date,
      weekday: d.weekday,
      shown,
      today: !!d.date && d.date === store.today(),
      changed: d.meals.some((m) => st.changedMeals.includes(m.id)),
      p: full ? Math.min(top, height[i] / scale) : 0,
      bar: full ? (shown ? 'pick' : 'full') : ready && planned ? 'stub' : '',
      eat: kcal[i] ? `${(days[i].eaten.kcal / kcal[i]) * 100}%` : '0%',
      value: kcal[i] && shown ? fmt(kcal[i]) : '',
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
  const avg = plan === true ? store.weekAverage(v.days) : null;
  const title = v.offset === 0 ? 'Week so far' : v.offset === 1 ? 'Next week' : `Week of ${dateOf(v.days[0].date)}`;
  // A week still to come has nothing to tick: it counts the days it has planned.
  const ahead = v.days[0].date > store.today();
  const sub = plan !== true ? '' : !avg ? 'No meals' : ahead ? `${avg.days} of 7 days` : `${avg.days} of ${avg.of} days ticked`;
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
const PORTIONS = { 0.5: '½ portion', 0.75: '¾ portion', 1.5: '1½ portions', 2: '2 portions' };

function slotLabel(slot, date) {
  if (slot === 'breakfast') return 'Breakfast';
  // On weekends the main meal is the midday one and the small one is in the evening.
  const midday = isWeekend(date) === (slot === 'main');
  return slot === 'main' ? `Main meal · ${midday ? 'midday' : 'evening'}` : midday ? 'Midday' : 'Evening';
}

// A blocked change says why; any other refusal has nothing to add to what is on screen. One kept to
// be sent later is made as far as this page goes.
const made = (result) => {
  if (result.blocked) store.blocked();
  return result.ok || !!result.queued;
};

const UNDO_MS = 5000;
// Meal id -> {undo, until} of a changed record just unticked, held while its message could still be up.
const unticked = new Map();
// A change that is only queued is not yet saved, whatever it did here.
const offerUndo = (result, words, undo) => toast(result.queued ? 'Not saved' : words, { duration: UNDO_MS, action: { label: 'Undo', onclick: () => {
  if (!undo()) toast('Not saved: it was changed elsewhere first', { refusal: true });
} } });
// False when the record was changed meanwhile, so that there was nothing to put back.
function takeBack(result) {
  const undone = result.undo();
  made(undone);
  if (undone.queued) toast('Not saved');
  return !undone.changed;
}

// The undo of a tick, which also brings back what unticking those meals a moment before took away.
function undoTick(result) {
  const earlier = result.recordIds.map((id) => unticked.get(id)).filter((u) => u && Date.now() < u.until).map((u) => u.undo);
  const undo = () => [takeBack(result), ...earlier.map((back) => back())].includes(true);
  return { undo, restores: earlier.length > 0 };
}

// Read at the tap, so that it acts on the record as it is by then.
function tick(date, slot) {
  const row = store.eatenDay(date).rows.find((r) => r.slot === slot);
  if (!row) return;
  const { record } = row;
  const result = record ? store.clearMeal(date, slot) : store.recordMeal(date, slot);
  if (!made(result)) return;
  if (!record) {
    // A second tap on the circle must not take the place of the only way back.
    const { undo, restores } = undoTick(result);
    if (restores) {
      unticked.set(result.recordIds[0], { undo, until: Date.now() + UNDO_MS });
      offerUndo(result, 'Ticked', undo);
    }
    return;
  }
  if (plainTick(record, row.plan)) return;
  const [id] = result.recordIds;
  const undo = () => takeBack(result);
  unticked.set(id, { undo, until: Date.now() + UNDO_MS });
  offerUndo(result, row.plan ? 'Back to the plan' : 'Cleared', undo);
}

// The rows stay the same elements, so that a circle fills in place and keeps the focus.
const lines = new Map();

function line(id, circle, onTick, onOpen, onEdit) {
  const had = lines.get(id);
  if (had?.circle === circle) return had;
  const row = { circle, key: '' };
  row.mark = circle
    ? h('button.bd-mark', { type: 'button', dataset: { f: `tick:${id}` }, onclick: onTick })
    : h('span.bd-mark');
  row.body = h('button.bd-meal-body', { type: 'button', dataset: { f: id }, onclick: () => onOpen() });
  row.kcal = h('span.bd-meal-kcal');
  row.edit = onEdit && h('button.icon-btn.bd-edit', { type: 'button', dataset: { f: `edit:${id}` }, onclick: onEdit }, icon('edit'));
  row.el = h('div.bd-meal', row.mark, row.body, row.kcal);
  lines.set(id, row);
  return row;
}

function fillLine(row, c) {
  const key = JSON.stringify(c);
  if (row.key === key) return row.el;
  row.key = key;
  row.el.className = ['bd-meal', c.status, c.main && 'main', c.changed && 'changed'].filter(Boolean).join(' ');
  row.mark.replaceChildren(icon(c.icon));
  if (row.circle) {
    row.mark.setAttribute('aria-pressed', String(c.status !== 'planned'));
    row.mark.setAttribute('aria-label', [c.name || c.label, c.status === 'skipped' ? 'skipped' : 'eaten', c.unsaved && 'not saved'].filter(Boolean).join(', '));
  }
  const tags = [
    c.taste && h('span.chip.bd-taste', icon(c.taste === 'love' ? 'heart' : c.taste === 'never' ? 'close' : 'check'), cap(c.taste)),
    c.newToYou && h('span.chip.accent', icon('leaf'), 'New to you'),
  ].filter(Boolean);
  const meta = [c.protein != null && h('span', `${c.protein} g protein`), c.fibre != null && h('span', `${c.fibre} g fibre`)].filter(Boolean);
  row.body.replaceChildren(...[
    h('span.bd-meal-slot', c.label, c.changed && h('span.chip.accent', 'Changed')),
    h('span.bd-meal-name', c.name),
    ...c.was.map((words) => h('span.bd-meal-was', words)),
    meta.length > 0 && h('span.bd-meal-meta', meta),
    tags.length > 0 && h('span.bd-tags', tags),
    c.unsaved && h('span.k-unsaved', icon('alert', 14), 'Not saved'),
  ].filter(Boolean));
  if (row.edit) row.edit.setAttribute('aria-label', `Change ${c.name || c.label}`);
  place(row.kcal, [
    c.kcal != null && part(`kcal:${row.body.dataset.f}`, [c.kcal, c.status === 'skipped'], () =>
      h('span.bd-meal-figure', h('b', c.status === 'skipped' ? '–' : fmt(c.kcal)), h('small', 'kcal'))),
    row.edit,
  ].filter(Boolean));
  return row.el;
}

function mealRow(meal, day, st) {
  const { date } = day;
  const { record, slot, figures } = meal;
  const dish = meal.dish ? store.dishOf(meal.dish) : null;
  const skipped = record?.state === 'skipped';
  const planned = record?.planned;
  const row = line(meal.id, day.open && day.when !== 'ahead', () => tick(date, slot),
    () => (row.dish ? go(`dish/${row.dish}`) : openMeal(date, slot)),
    (day.open || day.when === 'ahead') && (() => openMeal(date, slot)));
  row.dish = meal.dish;
  return fillLine(row, {
    status: !record ? 'planned' : record.state,
    icon: !record ? SLOT_ICON[slot] : skipped ? 'minus' : 'check',
    main: meal.isMain,
    changed: st.changedMeals.includes(meal.id),
    label: slotLabel(slot, date),
    name: meal.name,
    was: [
      planned && planned.dish !== record.dish && `Planned: ${planned.name}`,
      skipped && 'Skipped',
      !skipped && record && PORTIONS[record.portion],
      !skipped && record && !record.dish && 'Rough estimate',
    ].filter(Boolean),
    kcal: figures.kcal,
    protein: skipped ? null : figures.proteinG,
    fibre: skipped ? null : figures.fibreG,
    taste: record ? null : st.snapshot.taste.find((t) => t.dish === meal.dish)?.mark,
    newToYou: !record && !!dish?.newToYou,
    unsaved: meal.unsaved,
  });
}

function extraRow(extra, day) {
  const { date } = day;
  const { record, figures, id } = extra;
  const edit = () => openExtra(date, id);
  const row = line(`extra:${id}`, false, null, () => (row.dish ? go(`dish/${row.dish}`) : edit()), day.open && edit);
  row.dish = extra.dish;
  return fillLine(row, {
    status: 'eaten', icon: 'check', label: 'Extra', name: extra.name,
    was: [PORTIONS[record.portion], !record.dish && 'Rough estimate'].filter(Boolean),
    kcal: figures.kcal, protein: figures.proteinG, fibre: figures.fibreG,
    unsaved: extra.unsaved,
  });
}

// Under the list of today or a past day: what was eaten beside the plan, and the rest of a past day.
function foot(day) {
  const { date } = day;
  const rest = day.when === 'past' && day.unmarked > 0;
  const label = day.unmarked === day.rows.length ? 'Tick all' : 'Tick the rest';
  const tickRest = () => {
    const result = store.tickAll(date);
    if (made(result)) offerUndo(result, `${store.dayOf(date).weekday} ticked`, undoTick(result).undo);
  };
  return part('foot', [date, rest && label], () => h('div.bd-foot',
    h('button.btn.quiet.bd-add', { type: 'button', dataset: { f: 'extra' }, onclick: () => openExtra(date, null) }, icon('plus'), 'Something extra'),
    rest && h('button.btn.soft.small', { type: 'button', dataset: { f: 'rest' }, onclick: tickRest }, icon('check'), label)));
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
  const { day } = v;
  const isToday = day.date === store.today();
  const { daysFrom, daysTo } = store.getState().snapshot;
  return part('strip', [day.date, daysFrom, daysTo, isToday], () => {
    const step = (by) => {
      // Across the edge of a week too, as far as the days the server sends.
      const to = day.date && addDays(day.date, by);
      return h('button.bd-step', {
        type: 'button', dataset: { f: by < 0 ? 'prev' : 'next' }, 'aria-label': by < 0 ? 'Previous day' : 'Next day',
        disabled: !to || to < daysFrom || to > daysTo, onclick: () => pick(to),
      }, icon(by < 0 ? 'back' : 'forward'));
    };
    return h('div.bd-strip', step(-1), h('div.bd-strip-day', h('b', isToday ? 'Today' : day.weekday), h('small', dateOf(day.date))), step(1));
  });
}

function noMeals(dates, label, firstRun) {
  return part('none', [dates, label, firstRun, store.canChange('plan')], () => h('div.bd-problem', h('h2', 'No meals'), planButton(dates, label),
    firstRun && h('button.btn.soft', { type: 'button', dataset: { f: 'add' }, onclick: () => go('add') }, icon('plus'), 'Add what you have')));
}

const fold = (line) => h('div.bd-fold', h('div', line));
// Folded away, a line keeps its old words until it has closed.
function say(el, line, words) {
  if (words && line.textContent !== words) line.textContent = words;
  if (el.classList.contains('off') !== !words) el.classList.toggle('off', !words);
}

// One line of the day's totals. It stays the same elements, so that its bar moves from where it was.
function totalRow(label) {
  const row = { key: '', value: h('b'), of: h('span'), eaten: h('i'), rest: h('i.rest') };
  row.track = h('div.track', row.eaten, row.rest);
  row.el = h('div.bd-tot', h('div.bd-tot-head', h('span.label', label), h('span.bd-tot-val', row.value, row.of)));
  row.head = row.el.firstChild;
  return row;
}

// Eaten is solid and what is left of the plan hatched; a day ahead is all plan, measured against the target.
function fillTotal(row, day, k, target, unit) {
  const ahead = day.when === 'ahead';
  const known = day.total[k] != null;
  const eaten = ahead ? 0 : day.eaten[k];
  const rest = ahead ? day.total[k] ?? 0 : day.rest[k];
  const full = Math.max(eaten + rest, target || 0) || 1;
  const diff = target == null || !known ? null : day.total[k] - target;
  let note = '';
  if (!ahead) note = rest > 0 ? `${fmt(rest)} ${day.when === 'past' ? 'not ticked' : 'still planned'}` : '';
  else if (target == null) note = 'Target not set';
  else if (diff != null) note = diff === 0 ? 'On target' : `${fmt(Math.abs(diff))} ${diff > 0 ? 'over' : 'under'}`;
  const c = {
    date: day.date,
    value: known ? fmt(ahead ? rest : eaten) : '–',
    of: target == null ? ` ${unit}` : ` of ${fmt(target)} ${unit}`,
    eaten: `${(eaten / full) * 100}%`,
    rest: `${(rest / full) * 100}%`,
    track: !ahead || diff != null,
    // Over the target, where it falls within each segment of the bar.
    over: diff > 0 && [(target / (eaten || 1)) * 100, ((target - eaten) / (rest || 1)) * 100],
    note,
  };
  const key = JSON.stringify(c);
  if (row.key === key) return row.el;
  row.key = key;
  // Another day's line starts in a new fold, so that it is in place at once.
  if (row.date !== c.date) {
    const note = h('div.bd-tot-note');
    Object.assign(row, { date: c.date, note, fold: fold(note) });
  }
  row.value.textContent = c.value;
  row.of.textContent = c.of;
  row.eaten.style.width = c.eaten;
  row.rest.style.width = c.rest;
  row.track.classList.toggle('over', !!c.over);
  if (c.over) [row.eaten, row.rest].forEach((segment, i) => segment.style.setProperty('--at', `${c.over[i]}%`));
  say(row.fold, row.note, c.note);
  place(row.el, [row.head, c.track && row.track, row.fold].filter(Boolean));
  return row.el;
}

let totals = null;

function dayTotals(day) {
  const t = store.targets();
  totals ??= {
    el: h('div.bd-totals'),
    rows: [['kcal', 'kcal'], ['proteinG', 'g'], ['fibreG', 'g']].map(([k, unit]) => ({ k, unit })),
  };
  const ahead = day.when === 'ahead';
  const rows = totals.rows.map((r, i) => {
    const label = [ahead ? 'Calories' : 'Calories eaten', 'Protein', 'Fibre'][i];
    // The label is the only part of a line that depends on the day.
    if (r.label !== label) Object.assign(r, { label, row: totalRow(label) });
    return fillTotal(r.row, day, r.k, t[r.k], r.unit);
  });
  const { difference } = day;
  const differs = !ahead && !!difference && day.planned.kcal > 0;
  const says = differs ? `The plan was ${fmt(day.planned.kcal)} kcal, so ${fmt(Math.abs(difference))} ${difference > 0 ? 'more' : 'less'}` : '';
  if (totals.date !== day.date) {
    const line = h('div.bd-diff');
    Object.assign(totals, { date: day.date, line, fold: fold(line) });
  }
  say(totals.fold, totals.line, says);
  place(totals.el, [...rows, totals.fold]);
  return totals.el;
}

function dayFigures(date) {
  return [
    dayTotals(store.eatenDay(date)),
    part('vitamins', [date], () => h('button.bd-link', { type: 'button', dataset: { f: 'vitamins' }, onclick: () => go(`vitamins/${date}`) },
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
    const eaten = day.date ? store.eatenDay(day.date) : null;
    const listed = eaten ? eaten.rows.length + eaten.extras.length : 0;
    if (listed) {
      parts.push(part('offers', [dates, store.canChange('plan')], () => (dates.length ? h('div.bd-offers', planButton(dates)) : null)));
    }
    parts.push(strip(v));
    if (!listed) parts.push(noMeals(dates, anyPlanned ? undefined : 'Plan the week', !anyPlanned && v.offset === 0));
    else parts.push(meals([...eaten.rows.map((r) => mealRow(r, eaten, st)), ...eaten.extras.map((x) => extraRow(x, eaten))]));
    if (eaten?.open && eaten.when !== 'ahead') parts.push(foot(eaten));
    if (listed && v.picked) parts.push(...dayFigures(day.date));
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

function refusedBecause(code, type, args) {
  const { date } = args;
  // A record's removal carries no slot but the one in its id; an extra has none.
  const record = type.startsWith('eaten.');
  const slot = record ? args.id.split(':')[1] : args.slot;
  if (code === 'given-up') return 'it could not be sent';
  if (type === 'plan.fill' && code === 'invalid') return 'those days have passed';
  const why = {
    // Records are private, so what got there first is this person's own other screen or Claude.
    changed: () => (record ? `${slot ? mealName(date, slot) : 'it'} was changed elsewhere first` : `somebody changed ${mealName(date, slot)} first`),
    'not-found': () => 'that dish is gone',
    // The server has not reached the day this device is on.
    invalid: () => (record && date > store.getState().snapshot.today ? 'check this device’s date' : 'that day can no longer be changed'),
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
  else if (type === 'meal.put' || type === 'plan.fill' || type.startsWith('eaten.')) toast(`${message}: ${refusedBecause(code, type, args)}`, { duration: SAID_MS, refusal: true });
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
    const find = (f) => roots.map((r) => r.querySelector(`[data-f="${f}"]`)).find(Boolean);
    // A tick can take its own control away: a meal that left the plan, or the button for the rest.
    (find(had) ?? (/^(tick:|rest$)/.test(had) ? find('extra') : null))?.focus({ preventScroll: true });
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
