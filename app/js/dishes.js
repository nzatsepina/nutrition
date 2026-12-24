// The list of dishes, adding or editing one, and putting one on a day.
import { back, h, icon, open, push, openSheet, register, toast, segmented, topRoute } from './kit.js';
import * as store from './store.js';
import { numberOf } from './account.js';

const SLOTS = [{ value: 'breakfast', label: 'Breakfast' }, { value: 'main', label: 'Main' }, { value: 'other', label: 'Small' }];
const FIGURES = [['kcal', 'Calories', 'kcal'], ['protein', 'Protein', 'g'], ['fibre', 'Fibre', 'g'], ['fat', 'Fat', 'g'], ['carb', 'Carbs', 'g']];
// The server's limits; it refuses a dish that passes any of them.
export const LIMITS = { name: 120, ingredient: 120, amount: 60, step: 2000, lines: 100, serves: 100, cookMin: 10000, figure: 1000000 };

// A change of route keeps the address's state flag.
export function go(route) {
  const { flag } = store.getState();
  location.hash = `#${route}${flag === 'ready' ? '' : `?state=${flag}`}`;
}

export const missingPage = (route) => push({ title: 'Dish', route, body: h('p.dish-missing', 'This dish is not on the menu') });

/* ---------- what is sent ---------- */

// A dish as the form edits it: numbers as typed, one object for each line.
export function draftOf(dish) {
  const text = (v) => (v == null ? '' : String(v));
  return {
    name: dish?.name ?? '',
    serves: dish ? dish.serves : 1,
    cookMin: text(dish?.cookMin),
    ...Object.fromEntries(FIGURES.map(([key]) => [key, text(dish?.[key])])),
    ingredients: dish ? dish.ingredients.map((i) => ({ ...i })) : [{ name: '', amount: '' }],
    steps: dish ? dish.steps.map((s) => ({ text: s })) : [],
  };
}

// The draft in the server's shape.
export function fieldsOf(draft) {
  const number = numberOf;
  const minutes = number(draft.cookMin);
  return {
    name: draft.name.trim().replace(/\s+/g, ' '),
    serves: draft.serves,
    cookMin: minutes == null ? null : Math.round(minutes),
    ...Object.fromEntries(FIGURES.map(([key]) => [key, number(draft[key])])),
    ingredients: draft.ingredients.map((i) => ({ name: i.name.trim(), amount: i.amount.trim() })).filter((i) => i.name || i.amount),
    steps: draft.steps.map((s) => s.text.trim()).filter(Boolean),
  };
}

// Only what differs from the dish the form opened on, so what was left alone is neither overwritten
// nor taken for a figure a person has checked.
export function changesOf(before, after) {
  const was = fieldsOf(before);
  return Object.fromEntries(Object.entries(fieldsOf(after)).filter(([key, v]) => JSON.stringify(v) !== JSON.stringify(was[key])));
}

const NAMES = { name: 'Name', serves: 'Portions', cookMin: 'Minutes to cook', ingredients: 'Ingredients', steps: 'Steps', ...Object.fromEntries(FIGURES) };

function shownValue(key, value) {
  if (key === 'ingredients') return value.map((i) => [i.name, i.amount].filter(Boolean).join(' ')).join(', ') || 'none';
  if (key === 'steps') return value.join(' ') || 'none';
  return value ?? 'none';
}

// The place of the first ingredient with an amount and no name, which the server would refuse; -1 if none.
export const unnamedIngredient = (draft) => draft.ingredients.findIndex((i) => !i.name.trim() && i.amount.trim());

// Putting a dish on a meal that holds `was`, and the command that takes it back once the put has its id.
// `suited` is what the dish suits before: a meal the put teaches it is taken back too.
export const placing = (date, slot, dish, was, suited) => ({
  put: { date, slot, dish, was },
  undo: (of) => ({ date, slot, dish: was, was: dish, undo: { of, ...(!suited.includes(slot) && { suits: suited }) } }),
});

// Shows a change the server makes to the meals a dish suits, until it answers.
const suiting = (id, from, to) => (snapshot) => {
  const dish = snapshot.dishes.find((d) => d.id === id);
  if (dish && JSON.stringify(dish.suits ?? []) === JSON.stringify(from)) dish.suits = to;
};

export const matching = (dishes, query) => {
  const q = query.trim().toLowerCase();
  return dishes.filter((d) => d.name.toLowerCase().includes(q));
};

// Makes the parent hold exactly these nodes, touching only those that are not already in place.
export function reconcile(parent, nodes) {
  const keep = new Set(nodes);
  for (const child of [...parent.children]) if (!keep.has(child)) child.remove();
  nodes.forEach((node, i) => { if (parent.children[i] !== node) parent.insertBefore(node, parent.children[i] ?? null); });
}

/* ---------- saying how it went ---------- */

const notSaved = () => {
  if (!store.getState().expired) toast('Not saved', { action: { label: 'Retry', onclick: () => store.retry() } });
};

// 'saved', 'kept' to be sent again, or 'refused' for good (which the shell has already said).
async function outcome(result, key) {
  if (await result.saved) return 'saved';
  return store.isUnsaved(key) ? 'kept' : 'refused';
}

// What a page's bar says while there is no connection or something is still to be sent.
function connectionNote() {
  const el = h('div.k-notice');
  let shown = '';
  const retry = () => {
    if (store.getState().expired) store.blocked();
    else if (!store.retry().ok) toast('Still offline');
  };
  el.update = () => {
    const st = store.getState();
    const n = st.unsaved.length;
    const text = [!st.online && 'Offline', n > 0 && `${n} not saved`].filter(Boolean).join(' · ');
    if (text === shown) return;
    shown = text;
    el.replaceChildren(...(!text ? [] : [h('div.k-banner.bar-notice', { role: 'status' },
      icon(st.online ? 'alert' : 'offline'),
      h('span', text),
      h('button.btn.small.soft', { type: 'button', onclick: retry }, icon('refresh'), 'Retry'))]));
  };
  return el;
}

/* ---------- list ---------- */

function openDishes() {
  let query = '';
  let blankShown = '';
  const rows = new Map(); // id -> its row, built once
  const input = h('input.input', { type: 'search', placeholder: 'Search', 'aria-label': 'Search dishes', autocomplete: 'off', oninput: () => { query = input.value; draw(); } });
  const add = h('button.k-add.ds-add', { type: 'button', 'aria-label': 'Add a dish', onclick: () => go('dish-new') }, icon('plus', 24));
  const bar = h('div.ds-bar', h('div.ac-search', input, icon('search')), add);
  const note = connectionNote();
  const list = h('div.rows');
  const blank = h('div');

  function rowOf(dish) {
    let row = rows.get(dish.id);
    if (!row) {
      const title = h('div.row-title');
      const sub = h('div.row-sub');
      const kcal = h('span');
      const el = h('button.row.flush.is-link', { type: 'button', onclick: () => go(`${drafts.get(dish.id)?.lost ? 'dish-edit' : 'dish'}/${dish.id}`) },
        h('div.row-body', title, sub), h('div.row-trail', kcal, h('small', 'kcal')));
      row = { el, title, sub, kcal, shown: '' };
      rows.set(dish.id, row);
    }
    const sub = [drafts.get(dish.id)?.lost && 'Not saved', dish.cookMin != null && `${dish.cookMin} min`, dish.estimated && 'Estimated'].filter(Boolean).join(' · ');
    const kcal = dish.kcal == null ? '–' : String(Math.round(dish.kcal));
    const shown = JSON.stringify([dish.name, sub, kcal]);
    if (row.shown !== shown) {
      row.shown = shown;
      row.title.textContent = dish.name;
      row.sub.textContent = sub;
      row.sub.hidden = !sub;
      row.kcal.textContent = kcal;
    }
    return row;
  }

  function emptyState(iconName, title, action) {
    return h('div.k-empty', h('span.k-empty-art', icon(iconName)), h('p.k-empty-title', title), action);
  }

  function drawBlank(kind) {
    if (kind === blankShown) return;
    blankShown = kind;
    const typed = query.trim();
    let content = null;
    if (kind === 'unloaded') content = emptyState('alert', 'Dishes did not load', h('button.btn.soft', { type: 'button', onclick: () => store.reload() }, icon('refresh'), 'Try again'));
    else if (kind === 'none') content = emptyState('utensils', 'No dishes', h('button.btn.primary', { type: 'button', onclick: () => go('dish-new') }, icon('plus'), 'Add a dish'));
    else if (kind) content = emptyState('search', 'No matches', h('button.btn.soft.k-add-query', { type: 'button', onclick: () => { openForm(null, typed); } }, h('span', `Add ${typed}`)));
    blank.replaceChildren(...(content ? [content] : []));
  }

  function draw() {
    const { snapshot } = store.getState();
    const unmade = [...drafts].filter(([id, d]) => d.lost && !d.opened && !store.dishOf(id)).map(([id, d]) => ({ id, name: d.draft.name }));
    const all = [...unmade, ...snapshot.dishes.filter((d) => !d.removed)];
    const shown = matching(all, query);
    bar.hidden = !all.length;
    note.update();
    reconcile(list, shown.map((d) => rowOf(d).el));
    drawBlank(!snapshot.today ? 'unloaded' : !all.length ? 'none' : !shown.length ? `match:${query.trim()}` : '');
  }

  const unsubscribe = store.subscribe(draw);
  draw();
  push({ title: 'Dishes', route: 'dishes', right: note, body: [bar, list, blank], onClose: unsubscribe });
}

/* ---------- what was typed and is not saved ---------- */

// By dish id, or 'new' for a dish never sent: what a form held when it was left, or what the server
// gave up on (`lost`). `opened` is the dish the form showed, null where there was none.
const drafts = new Map();
export const isLost = (id) => !!drafts.get(id)?.lost;

function keepRefused(notice) {
  if (notice.kind !== 'refused' || (notice.type !== 'dish.create' && notice.type !== 'dish.update')) return;
  const { id, was, ...typed } = notice.args;
  let held = drafts.get(id);
  if (!held) {
    const dish = notice.type === 'dish.update' && store.dishOf(id);
    if (notice.type === 'dish.update' && !dish) return;
    // The store still shows what was typed here, so what it covered is put back.
    const opened = dish ? structuredClone({ ...dish, ...was }) : null;
    held = { opened, draft: draftOf({ ...opened, ...typed }) };
  } else {
    const text = draftOf(typed);
    for (const key of Object.keys(typed)) held.draft[key] = text[key];
  }
  drafts.set(id, { ...held, lost: true });
  // A page of that dish would show it without what was typed, or not at all.
  queueMicrotask(() => {
    if (topRoute() !== `dish/${id}`) return;
    if (!held.opened) back();
    open(`dish-edit/${id}`);
  });
}

/* ---------- add and edit ---------- */

// The lines of a list that grows: each has its own inputs and a button that takes it out.
function lines(items, { blank, label, fields }) {
  const box = h('div.ds-lines');
  const addButton = h('button.btn.small.soft', { type: 'button', onclick: () => { const item = blank(); items.push(item); show(item).querySelector('input').focus(); limit(); } }, icon('plus'), label);
  const limit = () => { addButton.hidden = items.length >= LIMITS.lines; };
  function show(item) {
    const el = h('div.ds-line', fields(item), h('button.icon-btn', {
      type: 'button', 'aria-label': `Remove ${label.toLowerCase()}`,
      onclick: () => { items.splice(items.indexOf(item), 1); el.remove(); limit(); addButton.focus({ preventScroll: true }); },
    }, icon('close')));
    box.append(el);
    return el;
  }
  items.forEach(show);
  limit();
  return { box, parts: [box, addButton] };
}

const textInput = (object, key, label, maxlength) => {
  const el = h('input.input', { type: 'text', value: object[key], placeholder: label, 'aria-label': label, maxlength, autocomplete: 'off', oninput: () => { object[key] = el.value; } });
  return el;
};

// `dish` is the one being edited, or null for a new one, which may start from a typed name.
// `lostId` is a new one the server gave up on.
function openForm(dish, name = '', lostId) {
  const key = dish?.id ?? lostId ?? 'new';
  const held = drafts.get(key);
  // What the form opened on: what was typed is told from `original`, and the server is told `opened`,
  // so that it refuses to write over a change made meanwhile.
  let opened = dish && structuredClone(held?.opened ?? dish);
  const original = dish && draftOf(opened);
  const present = h('div', { role: 'status' });
  let unwatch = null;
  const draft = held ? structuredClone(held.draft) : draftOf(dish);
  if (held && dish) {
    // What was left alone shows the dish as it is now.
    const now = draftOf(dish);
    for (const field of Object.keys(now)) {
      if (JSON.stringify(draft[field]) !== JSON.stringify(original[field])) continue;
      draft[field] = original[field] = now[field];
      opened[field] = structuredClone(dish[field]);
    }
  }
  if (name && !draft.name) draft.name = name.slice(0, LIMITS.name);
  const initial = JSON.stringify(draft);
  const id = dish?.id ?? lostId ?? store.newId();
  let settled = false; // sent, or thrown away: nothing to keep on leaving
  let sending = false;
  let left = false;

  const save = h('button.btn.primary.small', { type: 'button', onclick: submit }, 'Save');
  // Empty is no figure; anything that is not a number up to `max` is not accepted.
  const wrong = (text, max) => { const n = numberOf(text); return n != null && !(n <= max); };
  const check = () => {
    save.disabled = sending || !draft.name.trim()
      || wrong(draft.cookMin, LIMITS.cookMin) || FIGURES.some(([key]) => wrong(draft[key], LIMITS.figure));
  };
  const nameInput = h('input.input', { type: 'text', value: draft.name, 'aria-label': 'Name', maxlength: LIMITS.name, autocomplete: 'off', oninput: () => { draft.name = nameInput.value; check(); } });

  const count = h('b.num');
  const less = h('button.icon-btn', { type: 'button', 'aria-label': 'One less portion', onclick: () => bump(-1) }, icon('minus'));
  const more = h('button.icon-btn', { type: 'button', 'aria-label': 'One more portion', onclick: () => bump(1) }, icon('plus'));
  const showCount = () => {
    count.textContent = draft.serves ?? '–';
    less.disabled = !(draft.serves > 1);
    more.disabled = draft.serves >= LIMITS.serves;
  };
  const bump = (by) => { draft.serves = Math.min(LIMITS.serves, Math.max(1, (draft.serves ?? 0) + by)); showCount(); };
  showCount();

  const numberInput = (key, label, max, className, attrs = {}) => {
    // A text box: a number box drops the comma of "12,5" as it is typed.
    const el = h(`input.${className}`, {
      type: 'text', value: draft[key], 'aria-label': label, autocomplete: 'off', ...attrs,
      oninput: () => { draft[key] = el.value; el.setAttribute('aria-invalid', wrong(el.value, max)); check(); },
    });
    return el;
  };
  const minutes = numberInput('cookMin', 'Minutes to cook', LIMITS.cookMin, 'input', { inputmode: 'numeric' });
  const figures = FIGURES.map(([key, label, unit]) => h('div.ac-row', h('span.ac-label', label),
    h('span.ac-num-wrap', numberInput(key, `${label}, ${unit}`, LIMITS.figure, 'ac-num', { inputmode: 'decimal', placeholder: '–' }), h('span.ac-unit', unit))));

  const ingredients = lines(draft.ingredients, {
    label: 'Ingredient',
    blank: () => ({ name: '', amount: '' }),
    fields: (item) => h('div.ds-ing', textInput(item, 'name', 'Ingredient', LIMITS.ingredient), textInput(item, 'amount', 'Amount', LIMITS.amount)),
  });
  const steps = lines(draft.steps, {
    label: 'Step',
    blank: () => ({ text: '' }),
    fields: (item) => textInput(item, 'text', 'Step', LIMITS.step),
  });
  const section = (title, ...kids) => h('section.ac-section', h('h2.ac-head', title), kids);

  const content = h('div.ac-page',
    present,
    h('label.field', h('span.label', 'Name'), nameInput),
    h('div.ac-pair',
      h('div.field', h('span.label', 'Portions'), h('div.ac-step', { role: 'group', 'aria-label': 'Portions' }, less, count, more)),
      h('label.field', h('span.label', 'Minutes to cook'), minutes)),
    section('Ingredients', ...ingredients.parts),
    section('In one portion', ...figures),
    section('Steps', ...steps.parts),
    dish && h('button.btn.quiet.block.ac-remove', { type: 'button', onclick: remove }, icon('trash'), 'Remove'),
    held && h('button.btn.quiet.block.ac-remove', { type: 'button', onclick: discard }, icon('undo'), 'Discard'));

  const note = connectionNote();
  const unsubscribe = store.subscribe(note.update);
  note.update();
  const mark = held?.lost && h('span.k-unsaved.ac-unsaved', { role: 'status' }, icon('alert', 14), h('span', 'Not saved'));
  const page = push({
    title: dish ? 'Edit dish' : 'Add a dish', route: dish || lostId ? `dish-edit/${id}` : 'dish-new', body: content,
    right: h('span.ac-bar-end', mark, note, save),
    // The list and the dish's page show whether something typed is still unsaved.
    onClose: () => { left = true; unwatch?.(); unsubscribe(); keepTyped(); store.emit(); },
  });
  check();

  function keepTyped() {
    if (settled) return;
    const typed = JSON.stringify(draft);
    if (typed === JSON.stringify(original ?? draftOf(null)) || (!held && typed === initial)) drafts.delete(key);
    else drafts.set(key, { draft, opened, lost: held?.lost });
  }

  function forget() {
    settled = true;
    drafts.delete(key);
  }

  function discard() {
    forget();
    page.close();
  }

  async function submit() {
    const missing = unnamedIngredient(draft);
    if (missing >= 0) return ingredients.box.children[missing].querySelector('input').focus();
    const changes = original ? changesOf(original, draft) : fieldsOf(draft);
    if (original && !Object.keys(changes).length) {
      forget();
      return page.close();
    }
    const was = original && Object.fromEntries(Object.keys(changes).map((key) => [key, opened[key]]));
    const figuresChanged = original && FIGURES.some(([key]) => key in changes);
    unwatch?.();
    present.replaceChildren();
    present.classList.remove('field');
    let code = '';
    const stop = store.onNotice((n) => { code = n.code; });
    // Only Claude gives vitamins, so while there are any the rest stays an estimate.
    const result = store.send(original ? 'dish.update' : 'dish.create', { id, ...changes, ...(original && { was }) }, {
      label: draft.name.trim(),
      patch: figuresChanged ? (s) => { const d = s.dishes.find((x) => x.id === id); if (d) d.estimated &&= Object.keys(d.vitamins).length > 0; } : undefined,
    });
    if (result.blocked) {
      stop();
      return store.blocked();
    }
    forget();
    // Nothing typed while the answer is on its way could be sent.
    sending = true;
    content.inert = true;
    check();
    const how = await outcome(result, `dish:${id}`);
    stop();
    sending = false;
    content.inert = false;
    check();
    if (how === 'refused') {
      // The form still holds it.
      settled = false;
      if (!left) drafts.delete(id);
      if (original && code === 'changed' && !left) showPresent(Object.keys(changes));
      return;
    }
    if (!left) {
      page.close();
      // Through the kit, so that the new page takes the closed form's place in history.
      if (!original) open(`dish/${id}`);
    }
    if (how === 'saved') toast('Saved');
    else notSaved();
  }

  // What the dish holds now where it has moved on. The next save replaces this, and keeps what was typed.
  function showPresent(keys) {
    const moved = new Set();
    const show = () => {
      const now = store.dishOf(id);
      if (!now) return;
      for (const key of keys) {
        if (JSON.stringify(now[key]) === JSON.stringify(opened[key])) continue;
        opened = { ...opened, [key]: structuredClone(now[key]) };
        original[key] = draftOf(now)[key];
        moved.add(key);
      }
      present.replaceChildren(...[...moved].map((key) => h('p.ds-replaces', `${NAMES[key]} now: ${shownValue(key, opened[key])}`)));
      // A field only while it says something, so that it takes no room in the form otherwise.
      present.classList.toggle('field', moved.size > 0);
      if (moved.size) present.scrollIntoView?.({ block: 'nearest' });
    };
    // The refusal's snapshot may still be held back by a press or a movement.
    unwatch = store.subscribe(show);
    show();
  }

  function remove() {
    const gone = store.getState().snapshot.dishes.find((d) => d.id === id);
    const copy = gone && structuredClone(gone);
    const label = original.name;
    const result = store.send('dish.remove', { id }, { label });
    if (result.blocked) return store.blocked();
    forget();
    page.close();
    // The page of the dish lies under its form, and goes with it.
    if (topRoute() === `dish/${id}`) back();
    toast(`${label} removed`, {
      action: {
        label: 'Undo',
        onclick: () => {
          const undone = store.send('dish.restore', { id }, {
            label,
            patch: (s) => { if (copy && !s.dishes.some((d) => d.id === id)) s.dishes.push({ ...copy, removed: false }); },
          });
          if (undone.blocked) store.blocked();
        },
      },
    });
  }
}

// Puts a dish on a meal that holds `was`, says `said` once the server has it and offers to take it
// back. `close` is not called when it was not done or was refused, so what asked stays open.
export async function putOnPlan(date, slot, id, was, said, close) {
  const label = store.dishOf(id)?.name;
  const suited = [...(store.dishOf(id)?.suits ?? [])];
  const learned = SLOTS.map((s) => s.value).filter((v) => v === slot || suited.includes(v));
  const { put, undo } = placing(date, slot, id, was, suited);
  const result = store.send('meal.put', put, { label, patch: suiting(id, suited, learned) });
  if (result.blocked) return store.blocked();
  const how = await outcome(result, `meal:${date}:${put.slot}`);
  // Refused because the meal changed meanwhile: what asked stays and shows what it holds now.
  if (how === 'refused') return;
  close();
  if (how === 'kept' && store.getState().expired) return;
  // Offered while the put still waits too: the undo queues behind it.
  toast(how === 'kept' ? 'Not saved' : said, {
    action: {
      label: 'Undo',
      onclick: async () => {
        const undone = store.send('meal.put', undo(result.id), { label, patch: suiting(id, learned, suited) });
        if (undone.blocked) return store.blocked();
        if (await outcome(undone, `meal:${date}:${put.slot}`) === 'kept') notSaved();
      },
    },
  });
}

/* ---------- add to the week ---------- */

function openPlace(id) {
  const thisWeek = store.week(0);
  let offset = 0;
  let day = Math.max(0, thisWeek.findIndex((d) => d.date === store.today()));
  let slot = 'main';
  let shown = null; // the dish the line says the meal holds
  let sending = false;

  const line = h('p.ds-replaces');
  const save = h('button.btn.primary.block', { type: 'button', onclick: submit });
  const dayLabel = h('span.label');
  const stepTo = (by, label, ic) => h('button.icon-btn', { type: 'button', 'aria-label': label, onclick: () => { offset += by; draw(); } }, icon(ic));
  const prev = stepTo(-1, 'This week', 'back');
  const next = stepTo(1, 'Next week', 'forward');
  const days = segmented({ options: thisWeek.map((d, i) => ({ value: i, label: d.weekday.slice(0, 2) })), value: day, onchange: (v) => { day = v; draw(); } });
  const slots = segmented({ options: SLOTS, value: slot, onchange: (v) => { slot = v; draw(); } });
  const at = () => store.week(offset)?.[day];
  const small = slots.querySelectorAll('button')[2];

  function draw() {
    // Called what the day itself calls it: in the evening on weekends, at midday otherwise.
    const { date } = at() ?? {};
    if (date) small.textContent = [0, 6].includes(new Date(date).getUTCDay()) ? 'Evening' : 'Midday';
    shown = at()?.meals.find((m) => m.slot === slot)?.dish ?? null;
    line.textContent = shown ? `Now ${store.dishOf(shown)?.name ?? 'another dish'}` : 'Now empty';
    save.textContent = shown && shown !== id ? 'Replace' : 'Add';
    // The server would still take a removed dish, which is no longer one to plan with.
    save.disabled = sending || shown === id || store.dishOf(id)?.removed !== false;
    dayLabel.textContent = offset ? 'Next week' : 'Day';
    prev.hidden = !(offset > 0 && store.week(offset - 1));
    next.hidden = !(offset < 1 && store.week(offset + 1));
  }

  const unsubscribe = store.subscribe(draw);
  draw();
  const sheet = openSheet({
    title: 'Add to the week', route: `dish-day/${id}`, onClose: unsubscribe,
    body: [
      h('div.field', h('div.ds-week', dayLabel, prev, next), days),
      h('div.field', h('span.label', 'Meal'), slots),
      line, save,
    ],
  });

  async function submit() {
    const { date, weekday } = at();
    sending = true;
    draw();
    await putOnPlan(date, slot, id, shown, `Added to ${weekday}`, () => sheet.close());
    sending = false;
    draw();
  }
}

export function mount() {
  const current = (id) => {
    const dish = store.dishOf(id);
    return dish && !dish.removed ? dish : null;
  };
  store.onNotice(keepRefused);
  let person = '';
  store.subscribe((st) => {
    const { id } = st.snapshot.me;
    // What one person typed is never shown to another.
    if (person && id !== person) drafts.clear();
    person = id;
  });
  // It is never stored, so leaving the page would lose it.
  globalThis.window?.addEventListener('beforeunload', (e) => {
    if (!drafts.size || store.isLeaving()) return;
    e.preventDefault();
    e.returnValue = '';
  });
  register('dishes', openDishes);
  register('dish-new', () => openForm(null));
  register('dish-edit', ([id]) => {
    if (current(id)) return openForm(current(id));
    return drafts.get(id)?.opened === null ? openForm(null, '', id) : missingPage(`dish-edit/${id}`);
  });
  register('dish-day', ([id]) => (current(id) && store.week(0) ? openPlace(id) : missingPage(`dish-day/${id}`)));
}
