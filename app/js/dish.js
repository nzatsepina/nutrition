// Dish page and the vitamins-and-minerals sheet.
import { h, icon, push, openSheet, register, toast, unloaded } from './kit.js';
import { go, isLost } from './dishes.js';

const MARKS = [
  { value: 'love', label: 'Love', icon: 'heart' },
  { value: 'fine', label: 'Fine', icon: 'check' },
  { value: 'never', label: 'Never', icon: 'close' },
];

// A bar stops here, so one very strong supplement does not flatten all the others; its total is still written out.
const MAX_SCALE = 300;

// How long a saved choice stays in sight before the bar goes.
const LINGER = 500;

export function mount({ store }) {
  const state = () => store.getState();

  // In place of what the data would say: that it is on its way, or did not come.
  const awaited = () => (state().ready.plan === 'error'
    ? unloaded('This did not load', () => store.reload())
    : h('div.ds-loading', { 'aria-busy': 'true', 'aria-label': 'Loading' }, [60, 85, 70].map((w) => h('i.bone', { style: { width: `${w}%`, height: '20px' } }))));

  /* ---------- dish page ---------- */

  const markOf = (id) => state().snapshot.taste.find((t) => t.dish === id)?.mark ?? null;

  function openDish(id) {
    const route = id ? `#dish/${id}` : undefined;
    const body = h('div.dish');
    const bar = h('div.taste-bar');
    const taste = h('section.taste', h('div.taste-clip', bar));
    const chip = h('button.chip.taste-chip', { type: 'button', dataset: { keep: 'taste' }, onclick: () => toggle() });
    const notice = h('div.k-notice');
    const key = `taste:${id}`;
    const keys = [key, `dish:${id}`];
    let drawn = null;
    let drawnTaste = null;
    let page = null;

    let open = null; // whether the bar is out; not known until the dish is
    let pick = null; // the choice that keeps the bar until it is saved
    let timer = null;
    let due = false; // the bar would have gone, but something was held down
    let down = false;

    function choose(mark) {
      const next = markOf(id) === mark ? null : mark;
      const mine = { mark: next };
      const before = pick;
      // Set first: the store redraws the page before it returns.
      pick = mine;
      const sent = store.setTaste(id, next);
      if (sent.blocked) {
        pick = before;
        return store.blocked();
      }
      clearTimeout(timer);
      due = false;
      setOpen(true);
      sent.saved.then((ok) => {
        if (pick !== mine) return;
        if (ok) linger();
        else if (!store.isUnsaved(key)) pick = null;
      });
    }

    function linger() {
      clearTimeout(timer);
      timer = setTimeout(() => {
        if (down) due = true;
        else {
          pick = null;
          setOpen(false);
        }
      }, LINGER);
    }

    function toggle() {
      // A choice still on its way keeps the bar.
      if (!open) setOpen(true);
      else if (!pick) setOpen(false);
    }

    function setOpen(next) {
      if (next === open) return;
      open = next;
      chip.setAttribute('aria-expanded', String(open));
      if (!open && chip.hidden) showChip();
      // Before the bar is hidden, which would drop the focus.
      if (!open && taste.contains(document.activeElement)) chip.focus({ preventScroll: true });
      taste.classList.toggle('closed', !open);
    }

    // The chip may wrap the row onto another line: what is below slides down to make room.
    function showChip() {
      const row = chip.closest('.dish-meta');
      const from = row.getBoundingClientRect().height;
      chip.hidden = false;
      const to = row.getBoundingClientRect().height;
      if (to > from && !matchMedia('(prefers-reduced-motion: reduce)').matches) {
        row.animate([{ height: `${from}px` }, { height: `${to}px` }], { duration: 350, easing: 'ease-out' });
      }
    }

    // Nothing moves while a finger or a button is down, so that the press lands where it was aimed.
    function press() {
      down = true;
      body.getAnimations?.({ subtree: true }).forEach((a) => a.pause());
    }

    function release() {
      down = false;
      body.getAnimations?.({ subtree: true }).forEach((a) => { if (a.playState === 'paused') a.play(); });
      if (due) {
        due = false;
        linger();
      }
    }
    const presses = [['pointerdown', press], ['pointerup', release], ['pointercancel', release]];

    function drawTaste() {
      const current = markOf(id);
      const offline = store.isOffline();
      const unsaved = keys.some((key) => store.isUnsaved(key));
      const lost = isLost(id) && !store.dishOf(id).removed;
      if (open === null) {
        // One left unsaved from before still has to say so where it can be changed.
        if (store.isUnsaved(key)) pick = { mark: current, failed: true };
        open = !current || !!pick;
        chip.hidden = open;
        chip.setAttribute('aria-expanded', String(open));
        taste.classList.toggle('closed', !open);
      } else if (pick) {
        // Sent again, a choice is saved without its first answer saying so.
        if (store.isUnsaved(key)) pick.failed = true;
        else if (pick.failed) {
          pick.failed = false;
          if (current === pick.mark) linger();
          else pick = null;
        }
      }
      const shown = JSON.stringify([current, offline, unsaved, lost]);
      if (shown === drawnTaste) return;
      drawnTaste = shown;
      const buttons = MARKS.map((m) => h('button.mark', {
        type: 'button', dataset: { mark: m.value, keep: m.value }, class: m.value, disabled: offline,
        'aria-pressed': String(current === m.value), onclick: () => choose(m.value),
      }, h('span.mark-ico', icon(m.icon)), m.label));
      keepingFocus(() => bar.replaceChildren(h('div.mark-row', { role: 'group', 'aria-label': 'Your taste' }, buttons)));
      const mark = MARKS.find((m) => m.value === current);
      chip.replaceChildren(icon(mark?.icon ?? 'minus', 14), h('span', mark?.label ?? 'No mark'));
      chip.setAttribute('aria-label', `Your taste: ${mark?.label ?? 'no mark'}`);
      chip.classList.toggle('accent', current === 'love');
      chip.classList.toggle('warn', current === 'never');
      // In the page's bar, where it takes no room from what can be pressed.
      const word = [offline && 'Offline', unsaved && 'Not saved yet'].filter(Boolean).join(' · ');
      notice.replaceChildren(...[
        // An edit the store gave up on is held by the form, not by the dish shown here.
        lost && h('button.k-unsaved.ac-unsaved', { type: 'button', dataset: { keep: 'lost' }, onclick: () => go(`dish-edit/${id}`) }, icon('alert', 14), h('span', 'Not saved')),
        word && h('div.save-fail.bar-notice', { role: unsaved ? 'alert' : 'status' },
          icon(offline ? 'offline' : 'alert'),
          h('span', word),
          unsaved && h('button.btn.small.soft', { type: 'button', onclick: retry }, icon('refresh'), 'Retry')),
      ].filter(Boolean));
    }

    function retry() {
      if (state().expired) return store.blocked();
      // A change stays unsaved while it is being sent again, so only the answer says how it went.
      store.retry().done.then(() => { if (keys.some((key) => store.isUnsaved(key))) toast('Still not saved'); });
    }

    // A redraw replaces the controls, so focus goes back to the one that had it.
    function keepingFocus(redraw) {
      const at = body.contains(document.activeElement) ? document.activeElement.dataset.keep : null;
      redraw();
      if (at) body.querySelector(`[data-keep="${at}"]`)?.focus({ preventScroll: true });
    }

    const figure = (v, unit) => (v == null ? '–' : `${Math.round(v)}${unit}`);
    const action = (className, name, label, to) => h(`button.btn.small.${className}`, { type: 'button', dataset: { keep: name }, onclick: () => go(to) }, icon(name), label);

    function content(dish) {
      if (!dish) return [state().ready.plan === true ? h('p.dish-missing', 'This dish is not on the menu') : awaited()];
      const facts = [['Protein', dish.protein], ['Fibre', dish.fibre], ['Fat', dish.fat], ['Carbs', dish.carb]];
      return [
        h('p.dish-line', dish.oneLine),
        h('div.dish-meta',
          dish.cookMin != null && h('span.chip', icon('clock'), `${dish.cookMin} min`),
          dish.newToYou && !dish.removed && h('span.chip.accent', 'New to you'),
          dish.estimated && h('span.chip', 'Estimated'),
          dish.removed && h('span.chip', 'Removed'),
          chip),
        !dish.removed && h('div.ds-actions',
          action('primary', 'calendar', 'Add to the week', `dish-day/${id}`),
          action('soft', 'edit', 'Edit', `dish-edit/${id}`)),
        h('div.nut',
          h('div.nut-kcal', h('b.num', figure(dish.kcal, '')), h('span', 'kcal')),
          h('dl.nut-facts', facts.map(([label, v]) => h('div', h('dt', label), h('dd.num', figure(v, ' g')))))),
        taste,
        dish.ingredients.length > 0 && [
          // The amounts are for the whole dish, the figures above for one portion of it.
          h('h2.dish-h.head-row', 'Ingredients', dish.serves != null && h('small', `${dish.serves} portion${dish.serves === 1 ? '' : 's'}`)),
          h('ul.ingredients', dish.ingredients.map((i) => h('li', h('span.ing-name', i.name), h('span.ing-amount.num', i.amount))))],
        dish.steps.length > 0 && [
          h('h2.dish-h', 'Steps'),
          h('ol.steps', dish.steps.map((s) => h('li', h('span', s))))],
      ];
    }

    // What did not change is left alone, so that the page keeps its place under a live update.
    function draw() {
      const dish = store.dishOf(id);
      const shown = JSON.stringify(dish ?? state().ready.plan);
      if (shown !== drawn) {
        drawn = shown;
        keepingFocus(() => body.replaceChildren(...content(dish).flat().filter(Boolean)));
        if (page) {
          page.title.textContent = dish?.name ?? 'Dish';
          page.el.setAttribute('aria-label', page.title.textContent);
        }
      }
      if (dish) drawTaste();
    }

    draw();
    const unsubscribe = store.subscribe(draw);
    presses.forEach(([type, on]) => window.addEventListener(type, on, true));
    const onClose = () => {
      unsubscribe();
      clearTimeout(timer);
      presses.forEach(([type, on]) => window.removeEventListener(type, on, true));
    };
    page = push({ title: store.dishOf(id)?.name ?? 'Dish', body, route, right: notice, onClose });
    return page;
  }

  /* ---------- vitamins and minerals ---------- */

  // The sheet's title line and body as they now are.
  function vitaminsOf(date) {
    const { snapshot } = state();
    const { plan } = state().ready;
    const valid = snapshot.days.some((d) => d.date === date);
    const rows = valid ? store.vitamins(date) : null;
    const eaten = valid && plan === true ? store.eatenDay(date) : null;
    const sources = [
      { label: 'Food', colour: 'food', of: (r) => r.food },
      ...store.supplementsOf().map((s) => ({ label: s.name, colour: `supp-${s.colour}`, of: (r) => r.added[s.id] })),
    ];
    let body;
    if (plan !== true) body = awaited();
    else if (!rows) body = h('p.vit-empty', valid ? 'No meals planned' : 'That day is not in the plan');
    else {
      const top = Math.max(...rows.map((r) => r.total));
      const scale = Math.min(MAX_SCALE, Math.max(200, Math.ceil(top / 50) * 50));
      body = h('div.vit',
        h('ul.vit-key', sources.map((s) => h('li', h(`i.sw.${s.colour}`), h('span', s.label)))),
        h('div.vit-scale', [100, 200].map((v) => h('span', { style: { '--at': v / scale }, class: v === scale ? 'end' : '' }, `${v}%`))),
        h('ul.vit-rows', rows.map((r) => {
          const parts = sources.filter((s) => s.of(r) > 0);
          const detail = parts.map((s) => `${s.label} ${s.of(r)}`).join(', ');
          return h('li.vit-row',
            h('span.vit-name', r.label),
            h('span.vit-bar', { role: 'img', 'aria-label': `${r.label} ${r.total} percent: ${detail}`, style: { '--scale': scale } },
              h('span.vit-track', parts.map((s) => h(`i.${s.colour}`, { style: { '--v': s.of(r) } }))),
              h('b.vit-tick', { style: { left: `${(100 / scale) * 100}%` } })),
            h('span.vit-total.num', `${r.total}%`));
        })),
        eaten.rough && h('p.vit-sub', 'Typed food is a rough estimate'));
    }
    const when = valid ? (date === store.today() ? 'today' : store.dayOf(date).weekday) : null;
    const counted = eaten && eaten.when !== 'ahead' ? (eaten.unmarked ? ', eaten so far' : ', eaten') : '';
    const who = when ? `${snapshot.me.name.trim().split(/\s+/)[0]}, ${when}${counted}` : '';
    // Everything the body is drawn from, to tell whether it would now be another.
    return { valid, known: plan === true, who, body, shown: JSON.stringify([plan, valid, rows, eaten?.rough, sources.map((s) => [s.label, s.colour])]) };
  }

  function openVitamins(date) {
    let now = vitaminsOf(date);
    const sub = h('p.vit-sub', now.who);
    sub.hidden = !now.who;
    // Only the body's content is replaced, so the sheet keeps its place and what has focus.
    const unsubscribe = store.subscribe(() => {
      const next = vitaminsOf(date);
      if (next.who !== now.who) {
        sub.textContent = next.who;
        sub.hidden = !next.who;
      }
      if (next.shown !== now.shown) sheet.body.replaceChildren(next.body);
      now = next;
    });
    // Until the plan is here, a day cannot be told from one that is not in it, and the address keeps it.
    const route = date && (now.valid || !now.known) ? `#vitamins/${date}` : '#vitamins';
    const sheet = openSheet({ title: 'Vitamins and minerals', body: now.body, route, onClose: unsubscribe });
    sheet.el.querySelector('.bsheet-head').firstElementChild.after(sub);
    sheet.el.classList.add('vit-sheet');
    return sheet;
  }

  register('dish', ([id]) => openDish(id));
  register('vitamins', ([date]) => openVitamins(date));
  return { openDish, openVitamins };
}
