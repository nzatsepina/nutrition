// The account menu and its pages: profile, time zone, goals, a supplement, household, settings.
import { h, icon, avatar, segmented, openOnce, push, popover, toast, register, setTheme, shell, unloaded } from './kit.js';
import * as store from './store.js';
import { goalOptions, nutrients } from './data.js';

// Browsers still give some cities their old names, which a server's time zone data may not hold.
const RENAMED = Object.fromEntries(Object.entries({
  'Africa/Asmera': 'Africa/Asmara', 'America/Godthab': 'America/Nuuk', 'America/Louisville': 'America/Kentucky/Louisville',
  'America/Indianapolis': 'America/Indiana/Indianapolis', 'America/Buenos_Aires': 'America/Argentina/Buenos_Aires',
  'America/Catamarca': 'America/Argentina/Catamarca', 'America/Cordoba': 'America/Argentina/Cordoba',
  'America/Jujuy': 'America/Argentina/Jujuy', 'America/Mendoza': 'America/Argentina/Mendoza', 'Asia/Calcutta': 'Asia/Kolkata',
  'Asia/Katmandu': 'Asia/Kathmandu', 'Asia/Rangoon': 'Asia/Yangon', 'Asia/Saigon': 'Asia/Ho_Chi_Minh',
  'Atlantic/Faeroe': 'Atlantic/Faroe', 'Europe/Kiev': 'Europe/Kyiv', 'Pacific/Enderbury': 'Pacific/Kanton',
  'Pacific/Ponape': 'Pacific/Pohnpei', 'Pacific/Truk': 'Pacific/Chuuk',
}));
const ACTIVITY_FACTOR = [1.0, 1.15, 1.3, 1.45, 1.6];
const PACE_KCAL = { 0.25: 275, 0.5: 550 };
const BODY = ['sex', 'age', 'heightCm', 'weightKg', 'activity', 'aim'];
const TARGETS = [['kcal', 'Calories', 'kcal', 500], ['protein', 'Protein', 'g', 10], ['fibre', 'Fibre', 'g', 5]];
const THEME = { light: 'light', dark: 'dark', system: 'auto' };
const THEME_KEY = 'appearance';
const PICTURE_PX = 512;

const snapshot = () => store.getState().snapshot;
const me = () => snapshot().me;
const pictureOf = () => snapshot().people.find((p) => p.id === me().id)?.picture ?? null;
const fmt = (n) => Math.round(n).toLocaleString('en-US');
const cap = (s) => s[0].toUpperCase() + s.slice(1);
const firstName = (name) => name.trim().split(/\s+/)[0];

// Draws again when one of the picked values is another than before, for as long as el is on the page.
function watch(el, pick, draw) {
  let seen = pick();
  const stop = store.subscribe(() => {
    if (!el.isConnected) return stop();
    const now = pick();
    if (now.every((x, i) => x === seen[i])) return;
    seen = now;
    draw();
  });
}

/* ---------- saying what was not saved ---------- */

function retry() {
  let refused = false;
  const off = store.onNotice((n) => { refused ||= n.kind === 'refused'; });
  store.retry().done.then(({ ok }) => {
    off();
    // A refusal has already been told.
    if (refused) return;
    // The store sends again by itself too, so what waits is asked, not only what this press sent.
    if (ok && !store.getState().unsaved.length) toast('Saved');
    else toast('Still not saved', { action: { label: 'Retry', onclick: retry } });
  });
}

// Keys of the changes the server gave up on or refused, until a page that said so is left.
const lost = new Set();

// The mark in a page's bar for the changes whose key `mine` picks. `held` says that something typed is
// not sent yet, and `send` sends it when `ready` says it can.
function unsavedMark(mine, { held = () => false, ready, send } = {}) {
  const told = new Set();
  let shown = '';
  let again = null;
  const el = h('button.k-unsaved.ac-unsaved', { type: 'button', onclick: () => again?.() });
  const forget = (keys) => {
    if ([...keys].filter((key) => lost.delete(key)).length) store.emit();
  };
  function draw() {
    const gone = [...lost].filter(mine);
    for (const key of gone) told.add(key);
    const waiting = store.getState().unsaved.some((e) => mine(e.key));
    const typed = held();
    el.hidden = !waiting && !typed && !gone.length;
    if (waiting) again = () => (store.getState().expired ? store.blocked() : retry());
    else if (typed) again = ready?.() ? send : null;
    else again = () => forget(gone);
    const next = waiting || (typed && again) ? 'refresh' : typed ? 'alert' : 'close';
    if (next === shown) return;
    shown = next;
    el.setAttribute('aria-label', `Not saved${next === 'refresh' ? '. Retry' : next === 'close' ? '. Dismiss' : ''}`);
    el.replaceChildren(icon(next, 14), h('span', 'Not saved'));
  }
  draw();
  const stop = store.subscribe(() => (el.isConnected ? draw() : stop()));
  return { el, draw, seen: () => forget(told) };
}

// Whether the change was taken. A refusal is told by the store's notice, so only the rest is said here.
function report(result, key) {
  if (result.blocked) {
    store.blocked();
    return false;
  }
  // Made again, so what went back before is no longer news.
  if (lost.delete(key)) store.emit();
  const say = () => toast('Not saved', { action: { label: 'Retry', onclick: retry } });
  if (result.queued) say();
  else result.saved.then((ok) => { if (!ok && store.isUnsaved(key) && !store.getState().expired) say(); });
  return true;
}

/* ---------- targets from body details ---------- */

// The server's formula, to the same rounding.
function suggest(g) {
  const bmr = 10 * g.weightKg + 6.25 * g.heightCm - 5 * g.age + (g.sex === 'male' ? 5 : -161);
  const shift = g.aim === 'maintain' ? 0 : (g.aim === 'lose' ? -1 : 1) * PACE_KCAL[g.pace || 0.25];
  const kcal = Math.max(1200, Math.round((bmr * ACTIVITY_FACTOR[g.activity] + shift) / 50) * 50);
  const protein = Math.round((g.weightKg * (g.aim === 'maintain' ? 1.3 : 1.6)) / 5) * 5;
  return { kcal, protein, fibre: Math.round((kcal * 14) / 1000) };
}

const complete = (g) => BODY.every((k) => g[k] != null);

function inForce(body, overrides) {
  const suggested = body && complete(body) ? suggest(body) : {};
  return Object.fromEntries(TARGETS.map(([k]) => [k, overrides[k] ?? suggested[k] ?? null]));
}

// Shows one's own targets at once; the server works out the ones it stores.
function showTargets(s) {
  const mine = s.people.find((p) => p.id === s.me.id);
  if (mine) mine.targets = inForce(s.me.body, s.me.overrides);
}

/* ---------- small parts ---------- */

const section = (title, ...kids) => h('div.ac-section', h('h2.ac-head', title), ...kids);
const row = (label, value) => h('div.ac-row', h('span.ac-label', label), value);

// What is typed in a number box, with a point or a comma: null when empty, NaN when it is no number.
export function numberOf(text) {
  const typed = text.trim();
  if (!typed) return null;
  // Commas before groups of three are thousands, as in "1,040"; "0,125" and "12,5" are decimals.
  const n = /^[1-9]\d{0,2}(,\d{3})+(\.\d*)?$/.test(typed) ? Number(typed.replaceAll(',', ''))
    : /^(\d+([.,]\d*)?|[.,]\d+)$/.test(typed) ? Number(typed.replace(',', '.')) : NaN;
  return Number.isFinite(n) ? n : NaN;
}

// Puts a value into a field, unless someone is in the middle of typing another there.
function show(input, value) {
  if (input === document.activeElement && input.value !== input.dataset.shown) return;
  input.value = input.dataset.shown = value == null ? '' : String(value);
}

function numberField({ min, max, unit, label, oninput, onchange }) {
  // A text box: a number box drops the comma of "12,5" as it is typed.
  const input = h('input.ac-num', { type: 'text', inputmode: 'decimal', autocomplete: 'off', 'aria-label': label });
  const read = () => {
    const v = numberOf(input.value);
    return v != null && v >= min && v <= max ? v : null;
  };
  const mark = () => input.setAttribute('aria-invalid', Number.isNaN(numberOf(input.value)));
  input.addEventListener('input', () => { mark(); oninput?.(read()); });
  input.addEventListener('change', () => {
    const v = read();
    if (v == null) input.value = input.dataset.shown;
    else input.dataset.shown = input.value;
    mark();
    onchange(v);
  });
  return { input, el: h('span.ac-num-wrap', input, h('span.ac-unit', unit)) };
}

// A choice that may not have been made yet.
function choice(options, onchange) {
  const seg = segmented({ options, value: '', onchange });
  return Object.assign(seg, {
    show(v) {
      seg.firstChild.hidden = v == null;
      if (v != null) seg.value = v;
    },
  });
}

/* ---------- menu ---------- */

let menu = null;
let goalsOpen = false;
let button = null;

function openMenu() {
  if (!button || (menu?.el.isConnected && !menu.el.classList.contains('closing'))) return;
  menu = popover(button, [
    { label: 'Your goals', icon: 'target', onclick: () => openOnce('goals') },
    { label: 'Household', icon: 'people', onclick: () => openOnce('household') },
    { label: 'Settings', icon: 'sliders', onclick: () => openOnce('settings') },
    { divider: true },
    { label: 'Your profile', icon: 'person', onclick: () => openOnce('profile') },
  ], { route: 'menu' });
}

function mountButton() {
  button = h('button.ac-btn', { type: 'button', 'aria-label': 'Account', 'aria-haspopup': 'menu', onclick: openMenu });
  shell.hero.account.append(button);
  const draw = () => button.replaceChildren(avatar({ name: me().name, photo: pictureOf() }, { size: 46, ring: true }));
  draw();
  watch(button, () => [me().name, pictureOf()], draw);
}

/* ---------- profile ---------- */

// Makes a photo small enough to keep, and leaves behind what the camera wrote into it.
async function shrink(file) {
  const image = await createImageBitmap(file);
  const scale = Math.min(1, PICTURE_PX / Math.max(image.width, image.height));
  const canvas = h('canvas');
  canvas.width = Math.max(1, Math.round(image.width * scale));
  canvas.height = Math.max(1, Math.round(image.height * scale));
  canvas.getContext('2d').drawImage(image, 0, 0, canvas.width, canvas.height);
  image.close();
  // A browser that cannot write WebP writes PNG, which at this size is within the limit too.
  return new Promise((resolve, reject) => {
    canvas.toBlob((blob) => (blob ? resolve(blob) : reject(new Error('no picture'))), 'image/webp', 0.85);
  });
}

async function sendPicture(file) {
  let small;
  try {
    small = await shrink(file);
  } catch {
    toast('That picture could not be read');
    return;
  }
  const result = await store.uploadPicture(small);
  if (result.blocked) store.blocked();
  else if (!result.ok && !store.getState().expired) toast('Picture not saved');
}

const saveProfile = (patch) => report(store.send('me.profile', patch, { label: 'Profile' }), 'profile');

function profilePage() {
  const file = h('input', { type: 'file', accept: 'image/*', hidden: true });
  file.addEventListener('change', () => {
    const picked = file.files[0];
    // Cleared, so that the same file can be picked again.
    file.value = '';
    if (picked) sendPicture(picked);
  });
  const photo = h('button.ac-photo-btn', { type: 'button', onclick: () => file.click() });
  const removePhoto = h('button.btn.quiet.small', { type: 'button', onclick: () => saveProfile({ picture: null }) }, 'Remove picture');
  const name = h('input.input.ac-name', { type: 'text', 'aria-label': 'Name', autocomplete: 'off', maxlength: 60 });
  name.addEventListener('blur', () => {
    const v = name.value.trim();
    const taken = v && v !== me().name && saveProfile({ name: v });
    name.value = name.dataset.shown = taken ? v : me().name;
  });
  name.addEventListener('keydown', (e) => { if (e.key === 'Enter') name.blur(); });
  const email = h('span.ac-dim');
  const zone = h('span.ac-dim');

  const draw = () => {
    const picture = pictureOf();
    photo.setAttribute('aria-label', picture ? 'Change picture' : 'Add picture');
    photo.replaceChildren(avatar({ name: me().name, photo: picture }, { size: 120, ring: true }), h('span.ac-badge', icon('camera')));
    removePhoto.hidden = !picture;
    show(name, me().name);
    email.textContent = me().email;
    zone.textContent = me().timeZone;
  };
  draw();

  const body = h('div.ac-page',
    h('div.ac-photo', photo, removePhoto, file),
    h('label.ac-inline', h('span.ac-label', 'Name'), name),
    h('div.ac-stack', h('span.ac-label', 'Email address'), email),
    h('button.ac-stack.ac-link', { type: 'button', onclick: () => zonePage(true) },
      h('span.ac-label', 'Time zone'), zone, icon('forward')));
  const mark = unsavedMark((key) => key === 'profile');
  push({ title: 'Your profile', body, route: 'profile', right: mark.el, onClose: mark.seen });
  watch(body, () => [me(), pictureOf()], draw);
}

function zonePage(fromProfile) {
  const list = h('div.rows');
  const query = h('input.input', { type: 'search', placeholder: 'Search cities', 'aria-label': 'Search time zones', autocomplete: 'off' });
  // "new york" finds America/New_York.
  const plain = (text) => text.trim().toLowerCase().replaceAll('_', ' ');
  const known = [...Intl.supportedValuesOf('timeZone').map((z) => RENAMED[z] ?? z), 'UTC'];
  const draw = () => {
    const q = plain(query.value);
    const now = me().timeZone;
    const zones = [...new Set([...known, now])].filter(Boolean).sort();
    list.replaceChildren(...zones.filter((z) => plain(z).includes(q)).map((z) =>
      h('button.row.flush.is-link', { type: 'button', onclick: () => { if (saveProfile({ timeZone: z })) page.close(); } },
        h('span.row-title', z), h('span.ac-radio', { class: z === now ? 'on' : '' }, z === now ? icon('check') : null))));
  };
  query.addEventListener('input', draw);
  const mark = unsavedMark((key) => key === 'profile');
  const page = push({ title: 'Time zone', body: [h('div.ac-search', query, icon('search')), list], route: 'zone', label: fromProfile ? 'Your profile' : 'Back', right: mark.el, onClose: mark.seen });
  draw();
  watch(list, () => [me().timeZone], draw);
}

/* ---------- goals ---------- */

// Body details typed and not saved: they are sent only once all of them are there.
let unsent = {};
let redrawGoals = () => {};

const details = () => ({ ...me().body, ...unsent });

function saveBody() {
  const g = details();
  if (!complete(g)) return;
  const args = { ...Object.fromEntries(BODY.map((k) => [k, g[k]])), pace: g.aim === 'maintain' ? null : g.pace ?? 0.25 };
  const before = me().body;
  if (before && Object.entries(args).every(([k, v]) => before[k] === v)) {
    unsent = {};
    return;
  }
  const result = store.send('me.body', args, { label: 'Goals', patch: showTargets });
  if (!report(result, 'goals')) return;
  // The store holds it from here; only a refusal would lose it.
  const sent = unsent;
  const person = me().id;
  unsent = {};
  result.saved.then((ok) => {
    if (ok || store.isUnsaved('goals') || me().id !== person) return;
    unsent = { ...sent, ...unsent };
    redrawGoals();
  });
}

const saveTargets = (next) => report(store.send('me.targets', next, { label: 'Goals', patch: showTargets }), 'goals');

function goalsPage() {
  // "My own" with no target of one's own yet is a choice of this page only.
  let own = false;
  const isOwn = () => own || Object.values(me().overrides).some((v) => v != null);
  const set = (key, v) => {
    if (v == null || v === me().body?.[key]) delete unsent[key]; else unsent[key] = v;
  };
  const choose = (key, v) => { set(key, v); saveBody(); refresh(); };
  const mark = unsavedMark((key) => key === 'goals' || key.startsWith('supplement:'), {
    held: () => Object.keys(unsent).length > 0, ready: () => complete(details()), send: () => { saveBody(); refresh(); },
  });

  const mode = segmented({ options: [{ value: 'suggested', label: 'Suggested' }, { value: 'own', label: 'My own' }], value: isOwn() ? 'own' : 'suggested',
    onchange: (v) => {
      own = v === 'own';
      const g = details();
      if (!own) saveTargets({ kcal: null, protein: null, fibre: null });
      else if (complete(g)) saveTargets(suggest(g));
      refresh();
    } });

  const targets = TARGETS.map(([key, label, unit, min]) => {
    const amount = h('b');
    const unset = h('span', 'Not set');
    const small = h('small', unit);
    const big = h('span.ac-big', unset, amount, small);
    const field = numberField({ min, max: 9999, unit, label, onchange: (v) => {
      if (v != null) saveTargets({ ...me().overrides, [key]: Math.round(v) });
      refresh();
    } });
    const back = h('span');
    const reset = h('button.ac-reset', { type: 'button', onclick: () => {
      own = true;
      saveTargets({ ...me().overrides, [key]: null });
      refresh();
    } }, icon('undo'), back);
    return { key, unit, amount, unset, small, big, field, reset, back, el: h('div.ac-target', h('span.ac-label', label), big, field.el, reset) };
  });

  const aim = choice(goalOptions.aim.map((v) => ({ value: v, label: cap(v) })), (v) => choose('aim', v));
  const pace = choice(goalOptions.pace.map((v) => ({ value: v, label: String(v) })), (v) => choose('pace', v));
  const paceSection = section('Pace, kg a week', pace);
  const sex = choice(goalOptions.sex.map((v) => ({ value: v, label: cap(v) })), (v) => choose('sex', v));

  const numbers = [['age', 'Age', 'years', 10, 100, true], ['heightCm', 'Height', 'cm', 100, 230], ['weightKg', 'Weight', 'kg', 30, 250]]
    .map(([key, label, unit, min, max, whole]) => {
      const read = (v) => (v == null || !whole ? v : Math.round(v));
      const field = numberField({ min, max, unit, label,
        oninput: (v) => { set(key, read(v)); refresh(); },
        onchange: (v) => { if (v == null) { delete unsent[key]; refresh(); } else choose(key, read(v)); } });
      return { key, label, field };
    });

  const levelName = h('span.ac-level-name');
  const slider = h('input.ac-slider', { type: 'range', min: 0, max: 4, step: 1, 'aria-label': 'Activity level' });
  const steps = [0, 1, 2, 3, 4].map(() => h('i'));
  const showLevel = (level) => {
    levelName.textContent = level == null ? 'Not set' : goalOptions.activity[level];
    slider.style.setProperty('--p', `${((level ?? 0) / 4) * 100}%`);
    steps.forEach((step, n) => step.classList.toggle('on', level != null && n <= level));
  };
  slider.addEventListener('input', () => showLevel(Number(slider.value)));
  slider.addEventListener('change', () => choose('activity', Number(slider.value)));
  // Pressing where an untouched slider already stands changes nothing, so the press itself chooses.
  slider.addEventListener('click', () => { if (details().activity == null) choose('activity', Number(slider.value)); });

  const bmi = h('span.ac-bmi-num');
  const bmiRange = h('span.chip.accent');
  const bmiSection = section('Body mass index', h('div.ac-bmi', bmi, bmiRange));

  const supplements = h('div.ac-supp-list');
  let listed = null;
  const drawSupplements = () => {
    const all = snapshot().supplements;
    if (all === listed) return;
    listed = all;
    const at = supplements.contains(document.activeElement) ? document.activeElement.dataset.supp : null;
    const rows = store.supplementsOf().map((s) =>
      h('button.ac-supp', { type: 'button', dataset: { supp: s.id }, onclick: () => supplementPage(s) },
        h('i.ac-dot', { class: `supp-${s.colour}` }), h('span.ac-label', s.name), h('span.ac-dim', `${s.serving}, ${s.perDay} a day`), icon('forward')));
    supplements.replaceChildren(...rows);
    rows.find((r) => r.dataset.supp === at)?.focus({ preventScroll: true });
  };

  function refresh() {
    mark.draw();
    const g = details();
    const mine = me().overrides;
    const suggested = complete(g) ? suggest(g) : {};
    const owned = isOwn();
    mode.value = owned ? 'own' : 'suggested';
    for (const t of targets) {
      const value = (owned ? mine[t.key] : null) ?? suggested[t.key] ?? null;
      t.big.hidden = owned;
      t.field.el.hidden = !owned;
      t.unset.hidden = value != null;
      t.amount.hidden = t.small.hidden = value == null;
      t.amount.textContent = value == null ? '' : fmt(value);
      show(t.field.input, value);
      t.reset.hidden = !(owned && mine[t.key] != null && suggested[t.key] != null && mine[t.key] !== suggested[t.key]);
      t.back.textContent = t.reset.hidden ? '' : `Suggested ${fmt(suggested[t.key])} ${t.unit}`;
    }
    aim.show(g.aim);
    paceSection.hidden = g.aim == null || g.aim === 'maintain';
    pace.show(g.pace || 0.25);
    sex.show(g.sex);
    for (const n of numbers) show(n.field.input, g[n.key]);
    show(slider, g.activity ?? 0);
    showLevel(slider.value === String(g.activity ?? 0) ? g.activity ?? null : Number(slider.value));
    bmiSection.hidden = g.heightCm == null || g.weightKg == null;
    if (!bmiSection.hidden) {
      const index = g.weightKg / (g.heightCm / 100) ** 2;
      bmi.textContent = index.toFixed(1);
      bmiRange.textContent = index < 18.5 ? 'Underweight' : index < 25 ? 'Healthy weight' : index < 30 ? 'Overweight' : 'Obese';
    }
    drawSupplements();
  }

  const body = h('div.ac-page',
    section('Daily targets', mode, h('div.ac-targets-list', targets.map((t) => t.el))),
    section('Aim', aim), paceSection,
    section('Body', sex, numbers.map((n) => row(n.label, n.field.el))),
    section('Activity level', h('div.ac-level', levelName, slider, h('div.ac-steps', steps))),
    bmiSection,
    section('Supplements', supplements,
      h('button.btn.soft.small', { type: 'button', onclick: () => supplementPage() }, icon('plus'), 'Add a supplement')));
  refresh();
  redrawGoals = refresh;
  goalsOpen = true;
  push({ title: 'Your goals', body, route: 'goals', right: mark.el, onClose: () => { goalsOpen = false; mark.seen(); } });
  watch(body, () => [me(), snapshot().supplements, store.getState().unsaved], refresh);
}

/* ---------- a supplement ---------- */

// Shown until the server says which colour it chose.
function freeColour(supplements) {
  let colour = 0;
  while (colour < 4 && supplements.some((s) => s.colour === colour)) colour++;
  return colour;
}

const fieldsOf = (s) => ({ name: s.name, serving: s.serving, perDay: s.perDay, takers: [...s.takers], amounts: { ...s.amounts } });

// Order says nothing about who takes it, nor about what is in it.
const comparable = (v) => JSON.stringify(Array.isArray(v) ? [...v].sort() : v && typeof v === 'object' ? Object.entries(v).sort() : v);
const sameValue = (a, b) => comparable(a) === comparable(b);

// What was typed in the form opened on `was`, carried over to what is saved now.
function rebase(draft, was, now) {
  const mine = (key) => (sameValue(draft[key], was[key]) ? now[key] : draft[key]);
  const amounts = { ...now.amounts };
  for (const { key } of nutrients) {
    if (draft.amounts[key] === was.amounts[key]) continue;
    if (draft.amounts[key] == null) delete amounts[key]; else amounts[key] = draft.amounts[key];
  }
  const takers = now.takers.filter((id) => draft.takers.includes(id) || !was.takers.includes(id));
  takers.push(...draft.takers.filter((id) => !was.takers.includes(id) && !takers.includes(id)));
  return { name: mine('name'), serving: mine('serving'), perDay: mine('perDay'), takers, amounts };
}

const NAMES = { name: 'Name', serving: 'Serving', perDay: 'A day', takers: 'Taken by' };

// The fields typed over that have also been saved anew since the form last looked.
const crossed = (draft, was, now) => [
  ...Object.keys(NAMES).filter((key) => !sameValue(draft[key], was[key]) && !sameValue(now[key], was[key])),
  ...nutrients.map((n) => n.key).filter((key) => draft.amounts[key] !== was.amounts[key] && now.amounts[key] !== was.amounts[key]),
];

// What is saved in those fields, which the form's own controls do not show.
function savedLines(keys, saved) {
  const { people } = snapshot();
  const takers = () => people.filter((p) => saved.takers.includes(p.id)).map((p) => firstName(p.name)).join(', ') || 'nobody';
  return [
    ...Object.entries(NAMES).filter(([key]) => keys.has(key)).map(([key, label]) => `${label} now: ${key === 'takers' ? takers() : saved[key]}`),
    ...nutrients.filter((n) => keys.has(n.key)).map(({ key, label, unit }) => `${label} now: ${saved.amounts[key] == null ? 'none' : `${saved.amounts[key]} ${unit}`}`),
  ];
}

function supplementPage(seed) {
  const id = seed?.id ?? store.newId();
  let opened = seed && fieldsOf(seed);
  const draft = fieldsOf(seed ?? { name: '', serving: '', perDay: 1, takers: [me().id].filter(Boolean) });
  // Each puts what the draft holds back into its control.
  const paints = [];
  let sending = false;
  let following = false;
  let left = false;
  const present = h('div', { role: 'status' });
  const overtaken = new Set();
  let said = '';
  const save = h('button.btn.primary.small', { type: 'button', onclick: submit }, 'Save');
  const unreadable = new Set(); // amounts typed that are no number
  const check = () => { save.disabled = sending || !draft.name.trim() || !draft.serving.trim() || !draft.takers.length || unreadable.size > 0; };
  const text = (key, label, maxlength) => {
    const input = h('input.input', { type: 'text', value: draft[key], 'aria-label': label, autocomplete: 'off', maxlength });
    input.addEventListener('input', () => { draft[key] = input.value; check(); });
    paints.push(() => { input.value = draft[key]; });
    return h('label.field', h('span.label', label), input);
  };

  const count = h('b.num');
  const less = h('button.icon-btn', { type: 'button', 'aria-label': 'One less a day', onclick: () => bump(-1) }, icon('minus'));
  const more = h('button.icon-btn', { type: 'button', 'aria-label': 'One more a day', onclick: () => bump(1) }, icon('plus'));
  const bump = (d) => {
    draft.perDay = Math.min(20, Math.max(1, draft.perDay + d));
    count.textContent = draft.perDay;
    less.disabled = draft.perDay === 1;
    more.disabled = draft.perDay === 20;
  };
  paints.push(() => bump(0));
  bump(0);

  let chosen = false; // whether the person has had a say in who takes it
  let buttons = new Map(); // person id -> their button and what it was built from
  const takers = h('div.ac-takers');
  const takenBy = h('div.field', h('span.label', 'Taken by'), takers);
  const paintTakers = () => { for (const [person, { el }] of buttons) el.setAttribute('aria-checked', draft.takers.includes(person)); };
  paints.push(paintTakers);
  const taker = (p) => {
    const name = firstName(p.name);
    return h('button.ac-taker', { type: 'button', role: 'checkbox', onclick: () => {
      chosen = true;
      draft.takers = draft.takers.includes(p.id) ? draft.takers.filter((x) => x !== p.id) : [...draft.takers, p.id];
      paintTakers();
      check();
    } }, avatar({ name, photo: p.picture }, { size: 36 }), name, icon('check'));
  };

  // The household may change, or arrive, while the form is open.
  function drawTakers() {
    const { people } = snapshot();
    if (people.length) {
      const here = (x) => people.some((p) => p.id === x);
      draft.takers = draft.takers.filter(here);
      // Who has left is no longer a change to send.
      if (opened) opened.takers = opened.takers.filter(here);
    }
    // With one person there is nothing to choose.
    if (people.length === 1 && (!seed || !draft.takers.length)) draft.takers = [people[0].id];
    else if (!seed && !chosen && !draft.takers.length && me().id) draft.takers = [me().id];
    const had = buttons;
    buttons = new Map(people.map((p) => {
      const from = JSON.stringify([p.name, p.picture]);
      return [p.id, had.get(p.id)?.from === from ? had.get(p.id) : { from, el: taker(p) }];
    }));
    const now = [...buttons.values()].map((b) => b.el);
    const before = [...had.values()].map((b) => b.el);
    if (now.length !== before.length || now.some((el, i) => el !== before[i])) {
      const focused = [...had].find(([, b]) => b.el === document.activeElement)?.[0];
      takers.replaceChildren(...now);
      buttons.get(focused)?.el.focus({ preventScroll: true });
    }
    takenBy.hidden = people.length < 2;
    paintTakers();
    check();
  }
  drawTakers();

  const amount = ({ key, label, unit, need }) => {
    const pct = h('span.ac-pct');
    const input = h('input.ac-num', { type: 'text', inputmode: 'decimal', autocomplete: 'off', value: draft.amounts[key] ?? '', 'aria-label': `${label}, ${unit}` });
    const read = () => {
      const v = numberOf(input.value);
      const bad = Number.isNaN(v);
      input.setAttribute('aria-invalid', bad);
      if (bad) unreadable.add(key); else unreadable.delete(key);
      check();
      if (v > 0) draft.amounts[key] = v; else delete draft.amounts[key];
      pct.textContent = v > 0 ? `${fmt((v / need) * 100)}%` : '';
    };
    input.addEventListener('input', read);
    input.addEventListener('change', () => { if (numberOf(input.value) === 0) input.value = ''; });
    paints.push(() => { if (!unreadable.has(key)) input.value = draft.amounts[key] ?? ''; read(); });
    read();
    return h('div.ac-amount', h('span.ac-label', label), h('span.ac-num-wrap', input, h('span.ac-unit', unit)), pct);
  };

  const content = h('div.ac-page',
    present,
    text('name', 'Name', 60),
    h('div.ac-pair', text('serving', 'Serving', 24),
      h('div.field', h('span.label', 'A day'), h('div.ac-step', { role: 'group', 'aria-label': 'Servings a day' }, less, count, more))),
    takenBy,
    section('In one serving', ...nutrients.map(amount)),
    seed && h('button.btn.quiet.block.ac-remove', { type: 'button', onclick: remove }, icon('trash'), 'Remove'));
  const mark = unsavedMark((key) => key === `supplement:${id}`);
  const page = push({
    title: seed ? 'Edit supplement' : 'Add a supplement', route: seed ? `supplement/${seed.id}` : 'supplement', right: h('span.ac-bar-end', mark.el, save), label: 'Your goals',
    body: content, onClose: () => { left = true; mark.seen(); },
  });
  check();
  watch(content, () => [snapshot().people], drawTakers);

  async function submit() {
    const fields = fieldsOf({ ...draft, name: draft.name.trim(), serving: draft.serving.trim() });
    let args = { id, ...fields };
    if (seed) {
      // Only what differs is sent: the form may be holding what somebody else has changed since.
      const changed = Object.keys(fields).filter((key) => !sameValue(fields[key], opened[key]));
      if (!changed.length) return page.close();
      const only = (from) => Object.fromEntries(changed.map((key) => [key, from[key]]));
      args = { id, ...only(fields), was: only(opened) };
    }
    const patch = seed ? undefined : (s) => {
      const added = s.supplements.find((x) => x.id === id);
      if (added && added.colour == null) added.colour = freeColour(s.supplements);
    };
    // Set before the send, which shows the change at once: that is not yet what is saved.
    sending = true;
    const result = store.send(seed ? 'supplement.update' : 'supplement.create', args, { label: fields.name, patch });
    if (!report(result, `supplement:${id}`)) {
      sending = false;
      return;
    }
    // Nothing typed while the answer is on its way could be sent.
    content.inert = true;
    check();
    const saved = await result.saved;
    sending = false;
    content.inert = false;
    check();
    if (saved || store.isUnsaved(`supplement:${id}`)) {
      if (!left) page.close();
    } else if (seed && !left) {
      follow();
    }
  }

  // After a refusal the form shows what is saved now, under what was typed, so that saving again
  // undoes nothing. A snapshot still held back is followed when it lands.
  function follow() {
    const catchUp = () => {
      const now = snapshot().supplements.find((s) => s.id === id);
      if (!now || sending) return;
      // Noted before `opened` moves on: `was` may only hold what the form has shown.
      for (const key of crossed(draft, opened, now)) overtaken.add(key);
      Object.assign(draft, rebase(draft, opened, now));
      opened = fieldsOf(now);
      sayPresent();
      for (const paint of paints) paint();
      check();
    };
    catchUp();
    if (!following) watch(content, () => [snapshot().supplements], catchUp);
    following = true;
    if (overtaken.size) present.scrollIntoView?.({ block: 'nearest' });
  }

  function sayPresent() {
    const lines = savedLines(overtaken, opened);
    if (JSON.stringify(lines) === said) return;
    said = JSON.stringify(lines);
    present.replaceChildren(...lines.map((line) => h('p.ds-replaces', line)));
    // A field only while it says something, so that it takes no room in the form otherwise.
    present.classList.toggle('field', lines.length > 0);
    if (lines.length) present.scrollIntoView?.({ block: 'nearest' });
  }

  function remove() {
    const { name } = seed;
    const index = snapshot().supplements.findIndex((s) => s.id === id);
    const item = structuredClone(snapshot().supplements[index]);
    const result = store.send('supplement.remove', { id }, { label: name });
    if (!report(result, `supplement:${id}`)) return;
    page.close();
    const undo = () => report(store.send('supplement.restore', { id }, {
      label: name,
      patch: (s) => { if (item && !s.supplements.some((x) => x.id === id)) s.supplements.splice(index, 0, structuredClone(item)); },
    }), `supplement:${id}`);
    result.saved.then((ok) => { if (ok) toast(`${name} removed`, { action: { label: 'Undo', onclick: undo } }); });
  }
}

function openSupplement([id] = []) {
  if (!goalsOpen) goalsPage();
  const seed = store.supplementsOf().find((s) => s.id === id);
  if (!id || seed) supplementPage(seed);
}

/* ---------- household ---------- */

function personRow(p, mine, admin) {
  let role = h('span.ac-dim', cap(p.role));
  let select = null;
  if (!mine && admin) {
    select = h('select', { 'aria-label': `${p.name}, role`, onchange: () => {
      const result = store.send('member.role', { person: p.id, role: select.value }, { label: 'Role' });
      if (!report(result, `role:${p.id}`)) select.value = p.role;
    } }, ['admin', 'member'].map((v) => h('option', { value: v, selected: v === p.role }, cap(v))));
    role = h('span.ac-select', select, icon('down'));
  }
  const stat = (label, value, unit) => h('div', h('small', label), h('span', value == null ? '–' : h('b.num', fmt(value)), value == null ? null : h('small', ` ${unit}`)));
  const edit = mine && h('button.btn.soft.small.ac-edit', { type: 'button', dataset: { edit: 'goals' }, onclick: () => openOnce('goals') }, 'Edit goals');
  const el = h('div.ac-person',
    h('div.ac-person-top', avatar({ name: p.name, photo: p.picture }, { size: 52 }), h('span.ac-person-name', p.name), role),
    h('div.ac-targets', TARGETS.map(([key, label, unit]) => stat(label, p.targets[key], unit))),
    edit);
  return { el, control: select || edit || null };
}

function householdPage() {
  const body = h('div.ac-page');
  let rows = new Map();
  const failed = unloaded('Household did not load', () => store.reload());
  const draw = () => {
    if (!snapshot().people.length) {
      rows = new Map();
      body.replaceChildren(...(store.getState().ready.plan === 'error' ? [failed] : []));
      return;
    }
    const admin = me().role === 'admin';
    const before = rows;
    rows = new Map(snapshot().people.map((p) => {
      const mine = p.id === me().id;
      const key = JSON.stringify([p, mine, admin]);
      const had = before.get(p.id);
      return [p.id, had?.key === key ? had : { key, ...personRow(p, mine, admin) }];
    }));
    // Rows that stay are not moved, so that a choice open in one of them stays open.
    if ([...before.keys()].join() !== [...rows.keys()].join()) {
      body.replaceChildren(...[...rows.values()].map((r) => r.el));
      return;
    }
    for (const [id, next] of rows) {
      const had = before.get(id);
      if (had === next) continue;
      const focused = had.el.contains(document.activeElement);
      had.el.replaceWith(next.el);
      if (focused) next.control?.focus();
    }
  };
  draw();
  const mark = unsavedMark((key) => key.startsWith('role:'));
  push({ title: 'Household', body, route: 'household', right: mark.el, onClose: mark.seen });
  watch(body, () => [snapshot().people, me().role, store.getState().ready.plan], draw);
}

/* ---------- settings ---------- */

function settingsPage() {
  const setting = (key, options) => {
    const seg = segmented({ options, value: me().settings[key], onchange: (v) => {
      const result = store.send('me.settings', { [key]: v }, { label: 'Settings' });
      if (!report(result, 'settings')) seg.value = me().settings[key];
    } });
    return seg;
  };
  const appearance = setting('appearance', [{ value: 'system', label: 'System' }, { value: 'light', label: 'Light' }, { value: 'dark', label: 'Dark' }]);
  const weekStart = setting('weekStart', [{ value: 'monday', label: 'Monday' }, { value: 'sunday', label: 'Sunday' }]);
  const body = h('div.ac-page', section('Appearance', appearance), section('Week starts on', weekStart));
  const mark = unsavedMark((key) => key === 'settings');
  push({ title: 'Settings', route: 'settings', body, right: mark.el, onClose: mark.seen });
  watch(body, () => [me()], () => {
    appearance.value = me().settings.appearance;
    weekStart.value = me().settings.weekStart;
  });
}

// The appearance is remembered in this browser, to be worn before the first snapshot arrives.
function wearTheme() {
  let { appearance } = me().settings;
  try {
    if (me().id) localStorage.setItem(THEME_KEY, appearance);
    else appearance = localStorage.getItem(THEME_KEY) ?? appearance;
  } catch { /* a browser that keeps nothing */ }
  setTheme(THEME[appearance] ?? 'auto');
}

export function mount() {
  wearTheme();
  let worn = me();
  store.subscribe(() => {
    if (me() === worn) return;
    worn = me();
    wearTheme();
  });
  mountButton();
  store.onNotice((n) => { if (n.kind === 'refused' && n.key) lost.add(n.key); });
  let online = store.getState().online;
  let person = me().id;
  store.subscribe((state) => {
    // What one person typed about their body is never sent or shown for another.
    if (me().id !== person) {
      person = me().id;
      unsent = {};
      lost.clear();
    }
    const back = state.online && !online;
    online = state.online;
    // The details go all at once, so what the others are by now is fetched first.
    if (back && Object.keys(unsent).length) store.refresh().then(() => { saveBody(); redrawGoals(); });
  });
  // They are never stored, so leaving the page would lose them.
  globalThis.window?.addEventListener('beforeunload', (e) => {
    if (store.isLeaving()) unsent = {};
    if (!Object.keys(unsent).length) return;
    e.preventDefault();
    e.returnValue = '';
  });
  for (const [name, open] of Object.entries({ profile: profilePage, zone: zonePage, goals: goalsPage, household: householdPage, settings: settingsPage })) register(name, () => open());
  register('supplement', openSupplement);
  register('menu', openMenu);
}
