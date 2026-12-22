// Dish page and the vitamins-and-minerals sheet.
import { h, icon, push, openSheet, register, toast } from './kit.js';

const MARKS = [
  { value: 'love', label: 'Love', icon: 'heart' },
  { value: 'fine', label: 'Fine', icon: 'check' },
  { value: 'never', label: 'Never', icon: 'close' },
];

// The three food and supplement sources, in the order they stack in a bar.
const SOURCES = [
  { key: 'food', label: 'Food' },
  { key: 'multi', label: 'Multivitamin', supplement: 'multivitamin' },
  { key: 'omega3', label: 'Omega-3', supplement: 'omega3' },
];

export function mount({ store }) {
  const state = () => store.getState();

  /* ---------- dish page ---------- */

  function openDish(id) {
    const dish = store.dishOf(id);
    if (!dish) {
      return push({ title: 'Dish', body: h('p.dish-missing', 'This dish is not on the menu'), route: id ? `#dish/${id}` : undefined });
    }
    let unsub = () => {};
    const taste = h('section.taste');
    const key = `taste:${id}`;

    const choose = (mark) => store.setTaste(id, state().taste[id] === mark ? null : mark);

    function drawTaste() {
      const current = state().taste[id] || null;
      const offline = store.isOffline();
      const focused = taste.contains(document.activeElement) ? document.activeElement.dataset.mark : null;
      const buttons = MARKS.map((m) => h('button.mark', {
        type: 'button', dataset: { mark: m.value }, class: m.value, disabled: offline,
        'aria-pressed': String(current === m.value), onclick: () => choose(m.value),
      }, h('span.mark-ico', icon(m.icon)), m.label));
      taste.replaceChildren(
        h('div.mark-row', { role: 'group', 'aria-label': 'Your taste' }, buttons),
        offline ? h('p.mark-note', 'Changes are unavailable offline') : [],
        store.isUnsaved(key) ? h('div.save-fail', { role: 'alert' },
          icon('alert'),
          h('span', 'Not saved yet'),
          h('button.btn.small.soft', { type: 'button', onclick: retry }, icon('refresh'), 'Retry')) : []);
      if (focused) taste.querySelector(`[data-mark="${focused}"]`)?.focus({ preventScroll: true });
    }

    function retry() {
      store.retry();
      if (store.isUnsaved(key)) toast('Still not saved');
      drawTaste();
    }

    // One row, for the relation that applies today; otherwise the cook-then-reheat note.
    const note = dish.batch && (store.batchNote(id, state().todayIndex) || store.batchNote(id, dish.batch.cookDay));

    const n = dish.nutrition;
    const facts = [['Protein', n.proteinG], ['Fibre', n.fibreG], ['Fat', n.fatG], ['Carbs', n.carbG]];

    const body = h('div.dish',
      h('p.dish-line', dish.oneLine),
      h('div.dish-meta',
        h('span.chip', icon('clock'), `${dish.cookMin} min`),
        dish.newToYou && h('span.chip.accent', 'New to you')),
      h('div.nut',
        h('div.nut-kcal', h('b.num', n.kcal), h('span', 'kcal')),
        h('dl.nut-facts', facts.map(([label, v]) => h('div', h('dt', label), h('dd.num', `${v} g`))))),
      taste,
      note && h('div.relation', h('span.relation-ico', icon(note.relation === 'cooked-for' ? 'bowl' : 'snow')), h('span.relation-text', note.text)),
      h('h2.dish-h', 'Ingredients'),
      h('ul.ingredients', dish.ingredients.map((i) => h('li', h('span.ing-name', i.name), h('span.ing-amount.num', i.amount)))),
      h('h2.dish-h', 'Steps'),
      h('ol.steps', dish.steps.map((s) => h('li', h('span', s)))));

    drawTaste();
    unsub = store.subscribe(drawTaste);
    return push({ title: dish.name, body, route: `#dish/${id}`, onClose: () => unsub() });
  }

  /* ---------- vitamins and minerals ---------- */

  function openVitamins(i) {
    const valid = Number.isInteger(i) && i >= 0 && i < state().days.length;
    const rows = valid ? store.vitamins(i) : null;
    const taken = new Set(store.supplementsOf().map((s) => s.id));
    const sources = SOURCES.filter((s) => !s.supplement || taken.has(s.supplement));
    let body;
    if (!rows) body = h('p.vit-empty', valid ? 'No meals planned' : 'That day is not in the plan');
    else {
      const top = Math.max(...rows.map((r) => r.total));
      const scale = Math.max(200, Math.ceil(top / 50) * 50);
      body = h('div.vit',
        h('ul.vit-key', sources.map((s) => h('li', h(`i.sw.${s.key}`), s.label))),
        h('div.vit-scale', [100, 200].map((v) => h('span', { style: { '--at': v / scale }, class: v === scale ? 'end' : '' }, `${v}%`))),
        h('ul.vit-rows', rows.map((r) => {
          const parts = sources.filter((s) => r[s.key] > 0);
          const detail = parts.map((s) => `${s.label} ${r[s.key]}`).join(', ');
          return h('li.vit-row',
            h('span.vit-name', r.label),
            h('span.vit-bar', { role: 'img', 'aria-label': `${r.label} ${r.total} percent: ${detail}`, style: { '--scale': scale } },
              h('span.vit-track', parts.map((s) => h(`i.seg-${s.key}`, { style: { '--v': r[s.key] } }))),
              h('b.vit-tick', { style: { left: `${(100 / scale) * 100}%` } })),
            h('span.vit-total.num', `${r.total}%`));
        })));
    }
    const sheet = openSheet({ title: 'Vitamins and minerals', body, route: valid ? `#vitamins/${i}` : '#vitamins' });
    const when = valid ? (i === state().todayIndex ? 'today' : state().days[i].weekday) : null;
    const head = sheet.el.querySelector('.bsheet-head');
    const sub = when && h('p.vit-sub', `${state().profile.firstName}, ${when}`);
    if (sub) head.firstElementChild.after(sub);
    sheet.el.classList.add('vit-sheet');
    return sheet;
  }

  register('dish', ([id]) => openDish(id));
  register('vitamins', ([i]) => openVitamins(i ? Number(i) : NaN));
  return { openDish, openVitamins };
}
