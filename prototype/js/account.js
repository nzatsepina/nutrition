// The account menu and its pages: profile, time zone, goals, household, settings.
import { h, icon, avatar, segmented, push, popover, toast, register, setTheme, shell } from './kit.js';
import * as store from './store.js';
import { goalOptions } from './data.js';

const ZONES = [
  'Asia/Almaty', 'Asia/Aqtobe', 'Asia/Aqtau', 'Asia/Atyrau', 'Asia/Oral', 'Asia/Qostanay', 'Asia/Qyzylorda',
  'Asia/Bishkek', 'Asia/Tashkent', 'Asia/Dushanbe', 'Asia/Ashgabat', 'Asia/Baku', 'Asia/Tbilisi', 'Asia/Yerevan',
  'Asia/Dubai', 'Asia/Novosibirsk', 'Asia/Omsk', 'Asia/Yekaterinburg',
  'Europe/Moscow', 'Europe/Istanbul', 'Europe/Kyiv', 'Europe/Berlin', 'Europe/Paris', 'Europe/London', 'UTC',
];
const ACTIVITY_FACTOR = [1.0, 1.15, 1.3, 1.45, 1.6];
const PACE_KCAL = { 0.25: 275, 0.5: 550 };
const THEME = { light: 'light', dark: 'dark', system: 'auto' };

const me = () => store.getState().me;
const profile = () => store.getState().profile;
const bodyOf = () => store.goalsOf(me());
const fmt = (n) => Math.round(n).toLocaleString('en-US');
const cap = (s) => s[0].toUpperCase() + s.slice(1);

// Reports a save that did not go through, with a visible way to try again.
function report(result, label = 'Not saved') {
  if (result.ok) return true;
  const again = () => {
    const r = store.retry();
    if (r.ok) toast('Saved');
    else toast('Still not saved', { action: { label: 'Retry', onclick: again } });
  };
  toast(result.blocked ? 'No connection' : label, result.queued ? { action: { label: 'Retry', onclick: again } } : {});
  return false;
}

/* ---------- targets from body details ---------- */

export function suggest(g) {
  const bmr = 10 * g.weightKg + 6.25 * g.heightCm - 5 * g.age + (g.sex === 'male' ? 5 : -161);
  const shift = g.aim === 'maintain' ? 0 : (g.aim === 'lose' ? -1 : 1) * PACE_KCAL[g.pace || 0.25];
  const kcal = Math.max(1200, Math.round((bmr * ACTIVITY_FACTOR[g.activity] + shift) / 50) * 50);
  const proteinG = Math.round((g.weightKg * (g.aim === 'maintain' ? 1.3 : 1.6)) / 5) * 5;
  return { kcal, proteinG, fibreG: Math.round((kcal * 14) / 1000) };
}

export function bmiOf(g) {
  const bmi = g.weightKg / (g.heightCm / 100) ** 2;
  const range = bmi < 18.5 ? 'Underweight' : bmi < 25 ? 'Healthy weight' : bmi < 30 ? 'Overweight' : 'Obese';
  return { value: Math.round(bmi * 10) / 10, range };
}

const inForce = (g) => ({ ...suggest(g), ...(g.override || {}) });

/* ---------- small parts ---------- */

const section = (title, ...kids) => h('div.ac-section', h('h2.ac-head', title), ...kids);
const row = (label, value) => h('div.ac-row', h('span.ac-label', label), value);

function numberField({ value, min, max, unit, onchange, label }) {
  const input = h('input.ac-num', { type: 'number', inputmode: 'decimal', min, max, value, 'aria-label': label });
  input.addEventListener('change', () => {
    const v = Number(input.value);
    if (input.value === '' || !(v >= min && v <= max)) { input.value = value; return; }
    value = v;
    onchange(v);
  });
  return h('span.ac-num-wrap', input, h('span.ac-unit', unit));
}

/* ---------- menu ---------- */

let menu = null;
let button = null;

function openMenu() {
  if (!button || (menu?.el.isConnected && !menu.el.classList.contains('closing'))) return;
  const go = (open) => () => open();
  menu = popover(button, [
    { label: 'Your goals', icon: 'target', onclick: go(goalsPage) },
    { label: 'Household', icon: 'people', onclick: go(householdPage) },
    { label: 'Settings', icon: 'sliders', onclick: go(settingsPage) },
    { divider: true },
    { label: 'Your profile', icon: 'person', onclick: go(profilePage) },
  ], { route: 'menu' });
}

function mountButton() {
  button = h('button.ac-btn', { type: 'button', 'aria-label': 'Account', 'aria-haspopup': 'menu', onclick: openMenu });
  shell.hero.account.append(button);
  let shown = '';
  const draw = () => {
    const p = profile();
    const key = `${p.name}|${p.picture}`;
    if (key === shown) return;
    shown = key;
    button.replaceChildren(avatar({ name: p.name, photo: p.picture }, { size: 46, ring: true }));
  };
  draw();
  store.subscribe(draw);
}

/* ---------- profile ---------- */

function profilePage() {
  const body = h('div.ac-page');
  const draw = () => {
    const p = profile();
    const file = h('input', { type: 'file', accept: 'image/*', hidden: true });
    file.addEventListener('change', () => {
      const f = file.files[0];
      if (!f) return;
      const url = URL.createObjectURL(f);
      if (report(store.saveProfile({ picture: url }))) draw(); else URL.revokeObjectURL(url);
    });
    const name = h('input.input', { type: 'text', value: p.name, 'aria-label': 'Name', autocomplete: 'off' });
    const commit = () => {
      const v = name.value.trim();
      if (!v || v === p.name) { name.value = p.name; return; }
      if (report(store.saveProfile({ name: v, firstName: v.split(/\s+/)[0] }))) draw(); else name.value = p.name;
    };
    name.addEventListener('blur', commit);
    name.addEventListener('keydown', (e) => { if (e.key === 'Enter') name.blur(); });
    body.replaceChildren(
      h('div.ac-photo',
        avatar({ name: p.name, photo: p.picture }, { size: 104, ring: true }),
        h('div.ac-photo-actions',
          h('button.btn.soft.small', { type: 'button', onclick: () => file.click() }, icon('camera'), p.picture ? 'Change picture' : 'Add picture'),
          p.picture && h('button.btn.quiet.small', { type: 'button', onclick: () => { if (report(store.saveProfile({ picture: null }))) draw(); } }, 'Remove'),
          file)),
      h('label.field', h('span.label', 'Name'), name),
      h('label.field', h('span.label', 'Email'), h('input.input', { type: 'email', value: p.email, readonly: true })),
      h('div.field', h('span.label', 'Time zone'),
        h('button.ac-pick', { type: 'button', onclick: zonePage }, icon('globe'), h('span', p.timeZone), icon('forward'))));
  };
  draw();
  push({ title: 'Your profile', body, route: 'profile' });
  const unsub = store.subscribe(() => { if (!body.isConnected) unsub(); else if (!body.contains(document.activeElement)) draw(); });
}

function zonePage() {
  const list = h('div.rows');
  const query = h('input.input', { type: 'search', placeholder: 'Search', 'aria-label': 'Search time zones', autocomplete: 'off' });
  const draw = () => {
    const q = query.value.trim().toLowerCase();
    const now = profile().timeZone;
    list.replaceChildren(...ZONES.filter((z) => z.toLowerCase().includes(q)).map((z) =>
      h('button.row.flush.is-link', { type: 'button', onclick: () => { if (report(store.saveProfile({ timeZone: z }))) page.close(); } },
        h('span.row-title', z), z === now ? h('span.ac-check', icon('check')) : null)));
  };
  query.addEventListener('input', draw);
  const page = push({ title: 'Time zone', body: [h('div.ac-search', query), list], route: 'zone' });
  draw();
}

/* ---------- goals ---------- */

function goalsPage() {
  const g = bodyOf();
  const body = h('div.ac-page');

  const commit = (patch) => {
    const before = { ...g, override: g.override && { ...g.override } };
    const result = store.save({ kind: 'goals', key: 'goals', label: 'Goals' }, () => {
      Object.assign(g, patch);
      Object.assign(store.person(me()).targets, inForce(g));
    });
    if (result.blocked) Object.assign(g, before);
    report(result);
    refresh();
    return !result.blocked;
  };

  const derived = h('div.ac-derived');
  function refresh() {
    const sug = suggest(g);
    const live = inForce(g);
    const mine = g.override || {};
    const target = (key, label, unit) => {
      const own = key in mine;
      const field = numberField({
        value: live[key], min: 0, max: 9999, unit, label,
        onchange: (v) => commit({ override: v === sug[key] ? withoutKey(mine, key) : { ...mine, [key]: v } }),
      });
      return h('div.ac-target',
        h('div.ac-target-main',
          h('span.ac-label', label),
          h('span.ac-tag', { class: own ? 'own' : '' }, own ? 'Yours' : 'Suggested')),
        field,
        own && h('button.ac-reset', { type: 'button', onclick: () => commit({ override: withoutKey(mine, key) }) },
          icon('undo'), `Suggested ${fmt(sug[key])} ${unit}`));
    };
    const bmi = bmiOf(g);
    derived.replaceChildren(
      section('Daily targets',
        target('kcal', 'Calories', 'kcal'), target('proteinG', 'Protein', 'g'), target('fibreG', 'Fibre', 'g'),
        g.override && h('button.btn.soft.small.ac-all', { type: 'button', onclick: () => commit({ override: null }) }, icon('undo'), 'Use all suggested')),
      section('Body mass index', h('div.ac-bmi', h('span.ac-bmi-num', bmi.value.toFixed(1)), h('span.chip.accent', bmi.range))));
  }

  const aim = segmented({ options: goalOptions.aim.map((v) => ({ value: v, label: cap(v) })), value: g.aim, onchange: (v) => {
    commit({ aim: v, pace: v === 'maintain' ? null : g.pace || 0.25 });
    pace.hidden = v === 'maintain';
    paceSeg.value = g.pace || 0.25;
  } });
  const paceSeg = segmented({ options: goalOptions.pace.map((v) => ({ value: v, label: String(v) })), value: g.pace || 0.25, onchange: (v) => commit({ pace: v }) });
  const pace = section('Pace, kg a week', paceSeg);
  pace.hidden = g.aim === 'maintain';

  const sex = segmented({ options: goalOptions.sex.map((v) => ({ value: v, label: cap(v) })), value: g.sex, onchange: (v) => commit({ sex: v }) });

  const levelName = h('span.ac-level-name', goalOptions.activity[g.activity]);
  const slider = h('input.ac-slider', { type: 'range', min: 0, max: 4, step: 1, value: g.activity, 'aria-label': 'Activity level' });
  slider.style.setProperty('--p', `${(g.activity / 4) * 100}%`);
  slider.addEventListener('input', () => {
    levelName.textContent = goalOptions.activity[slider.value];
    slider.style.setProperty('--p', `${(slider.value / 4) * 100}%`);
  });
  slider.addEventListener('change', () => commit({ activity: Number(slider.value) }));
  const steps = h('div.ac-steps', [0, 1, 2, 3, 4].map((n) => h('i', { class: n <= g.activity ? 'on' : '' })));
  slider.addEventListener('input', () => [...steps.children].forEach((d, i) => d.classList.toggle('on', i <= slider.value)));

  const supplements = store.supplementsOf(me());
  body.append(
    derived,
    section('Aim', aim), pace,
    section('Body', sex,
      row('Age', numberField({ value: g.age, min: 10, max: 100, unit: 'years', label: 'Age', onchange: (v) => commit({ age: v }) })),
      row('Height', numberField({ value: g.heightCm, min: 100, max: 230, unit: 'cm', label: 'Height', onchange: (v) => commit({ heightCm: v }) })),
      row('Weight', numberField({ value: g.weightKg, min: 30, max: 250, unit: 'kg', label: 'Weight', onchange: (v) => commit({ weightKg: v }) }))),
    section('Activity level', h('div.ac-level', levelName, slider, steps)),
    supplements.length ? section('Supplements', ...supplements.map((s) =>
      h('div.ac-supp', h('i.ac-dot', { class: s.id }), h('span.ac-label', s.name), h('span.ac-dim', s.amount)))) : null);
  refresh();
  push({ title: 'Your goals', body, route: 'goals' });
}

function withoutKey(obj, key) {
  const { [key]: _, ...rest } = obj;
  return Object.keys(rest).length ? rest : null;
}

/* ---------- household ---------- */

function householdPage() {
  const body = h('div.ac-page');
  const iAmAdmin = () => store.person(me()).role === 'admin';
  const draw = () => {
    body.replaceChildren(...store.household().map((p) => {
      const mine = p.id === me();
      const name = mine ? profile().name : p.name;
      const t = p.targets;
      const editable = !mine && iAmAdmin();
      const role = editable
        ? segmented({ options: [{ value: 'admin', label: 'Admin' }, { value: 'member', label: 'Member' }], value: p.role, onchange: (v) => {
          const result = store.save({ kind: 'role', key: `role:${p.id}`, label: 'Role' }, () => { store.person(p.id).role = v; });
          if (result.blocked) role.value = p.role;
          report(result);
        } })
        : h('span.chip', { class: p.role === 'admin' ? 'accent' : '' }, cap(p.role));
      return h('div.ac-person',
        h('div.ac-person-top', avatar({ name, photo: mine ? profile().picture : null }, { size: 52 }), h('span.ac-person-name', name),
          editable ? null : role),
        editable && role,
        h('div.ac-targets',
          h('div', h('b.num', t.kcal == null ? '–' : fmt(t.kcal)), h('small', 'kcal')),
          h('div', h('b.num', t.proteinG == null ? '–' : t.proteinG), h('small', 'g protein')),
          h('div', h('b.num', t.fibreG == null ? '–' : t.fibreG), h('small', 'g fibre'))));
    }));
  };
  draw();
  push({ title: 'Household', body, route: 'household' });
}

/* ---------- settings ---------- */

function settingsPage() {
  const s = store.getState().settings;
  const change = (key, v, after) => {
    const prev = s[key];
    const result = store.save({ kind: 'settings', key: `settings:${key}`, label: 'Settings' }, () => { s[key] = v; });
    if (result.blocked) { s[key] = prev; seg(key).value = prev; } else after?.(v);
    report(result);
  };
  const segs = {
    appearance: segmented({ options: [{ value: 'light', label: 'Light' }, { value: 'dark', label: 'Dark' }, { value: 'system', label: 'System' }], value: s.appearance,
      onchange: (v) => change('appearance', v, applyTheme) }),
    weekStart: segmented({ options: [{ value: 'monday', label: 'Monday' }, { value: 'sunday', label: 'Sunday' }], value: s.weekStart,
      onchange: (v) => change('weekStart', v) }),
  };
  const seg = (k) => segs[k];
  push({ title: 'Settings', route: 'settings', body: h('div.ac-page', section('Appearance', segs.appearance), section('First day of the week', segs.weekStart)) });
}

const applyTheme = (v) => setTheme(THEME[v] || 'auto');

export function mount() {
  applyTheme(store.getState().settings.appearance);
  mountButton();
  for (const [name, open] of Object.entries({ profile: profilePage, zone: zonePage, goals: goalsPage, household: householdPage, settings: settingsPage })) register(name, () => open());
  register('menu', openMenu);
}
