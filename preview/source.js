// The invented household behind the development preview, standing in for the server. It keeps
// what is done to it only until the page is reloaded, and copies only the rules on whose change it is
// and whether it was made against what is still saved.
import { applyCommand, nameKey } from '../app/js/store.js';
import { LEVELS, nutrients, standingOf } from '../app/js/data.js';
import {
  FOOD, MONDAY, TODAY, PLAN, SHOP, DONE_AT_START, EATEN, people, goals, supplements, settings, dishes, initialTaste, shopLists, buildStock,
} from './data.js';

// How far the "far" flag pushes the figures: well over on energy and protein, far under on fibre.
const FAR = { kcal: 1.5, proteinG: 1.15, fibreG: 0.35 };
const EMPTY_DAYS = { emptyday: [4], halfplanned: [4, 5, 6] };
// When each part of the snapshot arrives under the "loading" flag.
const ARRIVAL_MS = { days: 1200, shop: 2800, kitchen: 4400 };
const REPLACE_MS = 2500;

const addDays = (date, n) => new Date(Date.parse(date) + n * 864e5).toISOString().slice(0, 10);
const weekdayOf = (date) => (new Date(date).getUTCDay() + 6) % 7;
const targetsOf = (t) => ({ kcal: t.kcal, protein: t.proteinG, fibre: t.fibreG });
const unreachable = () => Object.assign(new Error('not reached'), { kind: 'unreachable' });

// The same value whatever order its fields are in, and its takers or suits.
const settled = (value, key) => {
  if (Array.isArray(value)) return key === 'takers' || key === 'suits' ? [...value].sort() : value.map((v) => settled(v));
  if (!value || typeof value !== 'object') return value;
  return Object.fromEntries(Object.keys(value).sort().map((k) => [k, settled(value[k], k)]));
};
const same = (a, b, key) => JSON.stringify(settled(a, key)) === JSON.stringify(settled(b, key));
const SAVED_IN = { 'dish.update': 'dishes', 'supplement.update': 'supplements', 'kitchen.update': 'kitchen' };

function mealsOn(date) {
  const i = weekdayOf(date);
  const [early, midday, evening] = PLAN[i];
  const weekend = i >= 5;
  return [
    { slot: 'breakfast', dish: early },
    { slot: 'main', dish: weekend ? midday : evening },
    { slot: 'other', dish: weekend ? evening : midday },
  ];
}

function dishesFor(flag) {
  return dishes.map(({ nutrition: n, taste, ...d }, at) => {
    const figure = (key) => Math.round(n[key] * (flag === 'far' && FAR[key] ? FAR[key] : 1));
    // A third of a day each, varying from dish to dish in a fixed way.
    const vitamins = Object.fromEntries(nutrients.map(({ key, need }, i) => [key, (need * FOOD[key] * (0.85 + 0.03 * ((at * 7 + i * 13) % 11))) / 300]));
    return {
      ...d, serves: 2, kcal: figure('kcal'), protein: figure('proteinG'), fibre: figure('fibreG'), fat: n.fatG, carb: n.carbG,
      estimated: d.estimated ?? false, vitamins, suits: [], removed: false,
    };
  });
}

function shopRows() {
  const names = Object.fromEntries(dishes.map((d) => [d.id, d.name]));
  return SHOP.map(([list, name, qty, unit, , needs, buy], i) => ({
    row: `s-${i + 1}`, name, amount: String(qty), unit, buy: buy ?? `${qty} ${unit}`, list, ticked: DONE_AT_START.has(i), added: false, addedAmount: null,
    needs: needs.map((n) => {
      const [dish, day] = n.split(':');
      return { date: addDays(MONDAY, Number(day)), dishId: dish, dishName: names[dish] };
    }),
  }));
}

function eatenRecords(all) {
  const dishOf = (id) => all.find((d) => d.id === id);
  return EATEN.map(({ ago, slot = null, dish, portion = 1, name, kcal }, i) => {
    const date = addDays(TODAY, -ago);
    const record = { id: slot ? `${date}:${slot}` : `x-${i}`, date, slot, mark: `m-${i}`, state: 'eaten', portion };
    const food = (d) => ({ kcal: d.kcal, protein: d.protein, fibre: d.fibre, fat: d.fat, carb: d.carb, vitamins: { ...d.vitamins } });
    if (!slot) return { ...record, dish: null, name, food: food({ kcal, protein: null, fibre: null, fat: null, carb: null }), planned: null };
    const planned = dishOf(mealsOn(date).find((m) => m.slot === slot).dish);
    const had = dishOf(dish) ?? planned;
    return { ...record, dish: had.id, name: had.name, food: food(had), planned: { dish: planned.id, name: planned.name, kcal: planned.kcal } };
  });
}

const levelIndex = (id) => LEVELS.findIndex((l) => l.id === id);

// The page leaves how an item kept by level stands to the server, which here is this.
function standLevels({ kitchen, shop }) {
  for (const item of kitchen.filter((i) => i.kind === 'level')) {
    const gap = levelIndex(item.need) - levelIndex(item.level);
    const asked = () => shop.some((r) => !r.ticked && r.needs.length && nameKey(r.name) === nameKey(item.name));
    if (item.need == null) item.standing = 'not-in-plan';
    else if (gap <= 0 && !asked()) item.standing = 'enough';
    else item.standing = gap <= 1 ? 'might-run-short' : 'buy-more';
  }
}

const kitchenItems = () => buildStock().map(({ count, unit, level, need, ...item }) => {
  const full = { ...item, amount: count ?? null, unit: unit ?? '', level: level ?? null, need: need ? String(need) : null };
  return { ...full, standing: standingOf(full) };
});

export function previewSnapshot(flag) {
  const empty = flag === 'empty';
  const days = [];
  for (let n = -14; n <= 14; n++) {
    const date = addDays(TODAY, n);
    const i = weekdayOf(date);
    const fromMonday = (Date.parse(date) - Date.parse(MONDAY)) / 864e5;
    // This week, and the Sunday before it for a week that starts on Sunday.
    const planned = !empty && fromMonday >= -1 && fromMonday < 7 && !(EMPTY_DAYS[flag] ?? []).includes(i);
    days.push({ date, meals: planned ? mealsOn(date) : [] });
  }
  const members = people.map((p) => ({ id: p.id, name: p.name, picture: p.picture, role: p.role, targets: targetsOf(p.targets) }));
  if (flag === 'notarget') members[0].targets.fibre = null;
  const [first] = people;
  const { override, ...body } = goals[first.id];
  const bare = flag === 'nogoals';
  if (bare) members[0].targets = { kcal: null, protein: null, fibre: null };
  const snapshot = {
    epoch: 'preview', revision: 1, today: TODAY, timeZone: first.timeZone, daysFrom: days[0].date, daysTo: days.at(-1).date, days,
    me: {
      id: first.id, name: first.name, email: first.email, timeZone: first.timeZone, role: first.role,
      settings: { ...settings }, body: bare ? null : body, overrides: { kcal: null, protein: null, fibre: null },
    },
    people: members,
    dishes: empty ? [] : dishesFor(flag),
    taste: empty ? [] : Object.entries(initialTaste).map(([dish, mark]) => ({ dish, mark })),
    supplements: empty || flag === 'nosupplements' ? [] : structuredClone(supplements),
    lists: shopLists.map((l) => ({ ...l })),
    shop: empty || flag === 'noshopping' ? [] : shopRows(),
    kitchen: empty ? [] : kitchenItems(),
  };
  snapshot.eaten = empty ? [] : eatenRecords(snapshot.dishes);
  standLevels(snapshot);
  return snapshot;
}

export function previewSource(flag) {
  const snapshot = previewSnapshot(flag);
  let offline = flag === 'offline';
  let mended = flag !== 'unsaved';
  let loads = 0;
  const failed = new Set();
  const done = new Set();
  const arriving = new Set(flag === 'loading' ? Object.keys(ARRIVAL_MS) : []);
  let onRevision = () => {};
  let onStatus = () => {};

  const current = () => {
    const copy = structuredClone(snapshot);
    for (const part of arriving) delete copy[part];
    if (flag === 'error' && loads === 1) copy.days = null;
    return copy;
  };
  const changed = () => { snapshot.revision++; };
  const announce = () => { changed(); onRevision(snapshot.revision, snapshot.epoch); };

  const refuse = (code) => Object.assign(new Error(code), { kind: 'refused', code, snapshot: current() });

  // Turns down what the server would: a change made against something no longer saved, and a plan with
  // nothing to plan from.
  function check({ type, args }) {
    const { was } = args;
    if (type.endsWith('.create') && was !== undefined) throw refuse('invalid');
    if (type === 'plan.fill' && !snapshot.dishes.some((d) => !d.removed)) throw refuse('no-dishes');
    if (type === 'meal.put') {
      const day = snapshot.days.find((d) => d.date === args.date);
      if ((day?.meals.find((m) => m.slot === args.slot)?.dish ?? '') !== (was ?? '')) throw refuse('changed');
    }
    if (type.startsWith('eaten.')) checkEaten(type, args);
    if (!SAVED_IN[type] && type !== 'kitchen.step') return;
    const saved = snapshot[SAVED_IN[type] ?? 'kitchen'].find((x) => x.id === args.id);
    if (!saved) throw refuse('not-found');
    if (type === 'kitchen.step' && (saved.kind !== 'count' || (args.unit ?? saved.unit) !== saved.unit)) throw refuse('changed');
    if (type === 'kitchen.update' && args.amount != null) {
      const { wasUnit } = args;
      if (saved.kind !== 'count') {
        if (was != null || wasUnit != null) throw refuse('changed');
      } else {
        if (wasUnit === undefined && !args.kind) throw refuse('invalid');
        if (wasUnit !== saved.unit || (was != null && was !== saved.amount)) throw refuse('changed');
      }
    }
    if (type === 'dish.update' || type === 'supplement.update') {
      for (const [field, value] of Object.entries(was ?? {})) {
        if (!(field in args)) throw refuse('invalid');
        if (!same(value, saved[field], field)) throw refuse('changed');
      }
    }
  }

  // A record is of today or the fourteen days before. A put of what is already held, and a removal of
  // what is already gone, are accepted whatever was seen.
  function checkEaten(type, { was, ...args }) {
    if (!(args.date >= addDays(TODAY, -14) && args.date <= TODAY)) throw refuse('invalid');
    const held = snapshot.eaten.find((r) => r.id === args.id);
    if (!held && type === 'eaten.remove') return;
    if (held && type === 'eaten.put' && same({ ...held, mark: '' }, { ...args, mark: '' })) return;
    if ((held?.mark ?? null) !== (was ?? null)) throw refuse('changed');
  }

  // The server adds the difference to what is held by now, and keeps an item's number through a new
  // unit that the made-up data has no sums for.
  function asHeld(command) {
    if (command.type === 'kitchen.update' && command.args.unit !== undefined && command.args.amount === undefined) {
      const { amount } = snapshot.kitchen.find((i) => i.id === command.args.id);
      return { ...command, args: { ...command.args, amount } };
    }
    if (command.type !== 'kitchen.step') return command;
    const { id, was, now } = command.args;
    const { amount } = snapshot.kitchen.find((i) => i.id === id);
    return { ...command, args: { id, was: amount, now: Math.max(0, amount + now - was) } };
  }

  // Meals of a dish that is not there get the first one that is.
  function planned(date) {
    const there = snapshot.dishes.filter((d) => !d.removed).map((d) => d.id);
    return mealsOn(date).map((m) => (there.includes(m.dish) ? m : { ...m, dish: there[0] }));
  }

  // Another writer swaps two meals while the plan is open.
  function replacePlan() {
    for (const [n, slot, dish] of [[3, 'main', 'manti'], [4, 'breakfast', 'syrniki']]) {
      const meal = snapshot.days.find((d) => d.date === addDays(MONDAY, n)).meals.find((m) => m.slot === slot);
      meal.dish = dish;
    }
    announce();
  }

  return {
    // The invented household starts again with the page, so nothing done to it is kept either.
    keeps: false,
    // The invented household's day stays put, whatever the device's date.
    fixedDay: true,
    // Under "unsaved" the page would otherwise mend itself before the state could be seen.
    resends: flag !== 'unsaved',
    async load() {
      loads++;
      if (flag === 'error' && loads === 2) changed();
      return current();
    },
    listen(revision, online) {
      onRevision = revision;
      onStatus = online;
      if (offline) online(false);
      const timers = arriving.size ? Object.entries(ARRIVAL_MS).map(([part, ms]) => setTimeout(() => { arriving.delete(part); announce(); }, ms)) : [];
      if (flag === 'replacing') timers.push(setTimeout(replacePlan, REPLACE_MS));
      for (const t of timers) t.unref?.();
      return () => timers.forEach(clearTimeout);
    },
    async send(command, patch) {
      if (offline) throw unreachable();
      // Under "unsaved" nothing goes through until something is sent a second time.
      if (!mended) {
        if (!failed.has(command.id)) {
          failed.add(command.id);
          throw unreachable();
        }
        mended = true;
      }
      if (!command.for) throw refuse('invalid');
      if (command.for !== snapshot.me.id) throw refuse('other_person');
      if (done.has(command.id)) return current();
      check(command);
      done.add(command.id);
      applyCommand(snapshot, asHeld(command));
      patch?.(snapshot);
      for (const r of snapshot.shop) if (r.row.startsWith('new:')) r.row = `added:${nameKey(r.name)}`;
      if (command.type === 'plan.fill') {
        for (const day of snapshot.days) if (command.args.dates.includes(day.date) && !day.meals.length) day.meals = planned(day.date);
        if (!snapshot.shop.length && flag !== 'noshopping') snapshot.shop = shopRows();
      }
      standLevels(snapshot);
      changed();
      return current();
    },
    async upload(file, person) {
      if (person && person !== snapshot.me.id) throw refuse('other_person');
      const picture = URL.createObjectURL(file);
      applyCommand(snapshot, { type: 'me.profile', args: { picture } });
      changed();
      return current();
    },
    goOnline() {
      offline = false;
      onStatus(true);
    },
  };
}
