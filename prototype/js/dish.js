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
    let failed = null; // a mark that could not be saved, kept so Retry can try it again
    const key = `taste:${id}`;

    const choose = (mark) => {
      const next = state().taste[id] === mark ? null : mark;
      const res = store.setTaste(id, next);
      failed = res.blocked ? { mark: next } : null;
      if (res.blocked) drawTaste();
    };

    function drawTaste() {
      const current = state().taste[id] || null;
      const unsaved = store.isUnsaved(key);
      const focused = taste.contains(document.activeElement) ? document.activeElement.className : null;
      const buttons = MARKS.map((m) => h(`button.mark.${m.value}`, {
        type: 'button', 'aria-pressed': String(current === m.value), onclick: () => choose(m.value),
      }, icon(m.icon), m.label));
      taste.replaceChildren(
        h('div.mark-row', { role: 'group', 'aria-label': 'Your taste' }, buttons),
        failed || unsaved ? h('div.save-fail', { role: 'alert' },
          icon('alert'),
          h('span', failed ? 'Not saved' : 'Not saved yet'),
          h('button.btn.small.soft', { type: 'button', onclick: retry }, icon('refresh'), 'Retry')) : []);
      if (focused) taste.querySelector(`[class="${focused}"]`)?.focus({ preventScroll: true });
    }

    function retry() {
      if (failed) {
        const res = store.setTaste(id, failed.mark);
        failed = res.blocked ? failed : null;
      } else store.retry();
      if (failed || store.isUnsaved(key)) toast('Still not saved');
      drawTaste();
    }

    const relation = [];
    if (dish.batch) {
      relation.push(store.batchNote(id, dish.batch.cookDay), store.batchNote(id, dish.batch.eatDay));
    }

    const n = dish.nutrition;
    const facts = [['Energy', n.kcal, 'kcal'], ['Protein', n.proteinG, 'g'], ['Fibre', n.fibreG, 'g'], ['Fat', n.fatG, 'g'], ['Carbs', n.carbG, 'g']];

    const body = h('div.dish',
      h('p.dish-line', dish.oneLine),
      h('div.dish-meta',
        h('span.chip', icon('clock'), `${dish.cookMin} min`),
        dish.newToYou && h('span.chip.accent', 'New to you')),
      relation.length > 0 && h('ul.relations', relation.map((r) => h('li', icon(r.relation === 'cooked-for' ? 'utensils' : 'snow'), r.text))),
      taste,
      h('h2.dish-h', 'Ingredients'),
      h('ul.ingredients', dish.ingredients.map((i) => h('li', h('span.ing-name', i.name), h('span.ing-amount.num', i.amount)))),
      h('h2.dish-h', 'Steps'),
      h('ol.steps', dish.steps.map((s) => h('li', h('span', s)))),
      h('h2.dish-h', 'Nutrition'),
      h('dl.facts', facts.map(([label, v, unit]) => h('div', h('dt', label), h('dd.num', v, h('small', ` ${unit}`))))));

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
        h('ul.vit-rows', rows.map((r) => {
          const parts = sources.filter((s) => r[s.key] > 0);
          const detail = parts.map((s) => `${s.label} ${r[s.key]}`).join(', ');
          return h('li.vit-row',
            h('span.vit-name', r.label),
            h('span.vit-bar', { role: 'img', 'aria-label': `${r.label} ${r.total} percent: ${detail}`, style: { '--scale': scale } },
              parts.map((s) => h(`i.seg-${s.key}`, { style: { '--v': r[s.key] } })),
              h('b.vit-tick', { style: { left: `${(100 / scale) * 100}%` } })),
            h('span.vit-total.num', `${r.total}%`));
        })));
    }
    return openSheet({ title: 'Vitamins and minerals', body, route: valid ? `#vitamins/${i}` : '#vitamins' });
  }

  register('dish', ([id]) => openDish(id));
  register('vitamins', ([i]) => openVitamins(i ? Number(i) : NaN));
  return { openDish, openVitamins };
}
