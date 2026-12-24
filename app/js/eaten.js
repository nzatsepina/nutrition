// The sheet that records what was eaten, or changes what is planned on a day ahead.
import { h, icon, openSheet, register, reword, segmented, toast } from './kit.js';
import { LIMITS, matching, putOnPlan, reconcile } from './dishes.js';
import * as store from './store.js';

const PORTIONS = [[0.5, '½'], [0.75, '¾'], [1, '1'], [1.5, '1½'], [2, '2']].map(([value, label]) => ({ value, label }));
const SIZES = [{ value: 'small', label: 'Small' }, { value: 'medium', label: 'Medium' }, { value: 'large', label: 'Large' }];
const SIZE_OF = { 300: 'small', 600: 'medium', 900: 'large' };

const fmt = (n) => Math.round(n).toLocaleString('en-US');

// What the day calls the meal: the small one is the midday one on weekdays, the evening one on weekends.
function mealName(date, slot) {
  if (slot !== 'other') return slot === 'main' ? 'Main meal' : 'Breakfast';
  return [0, 6].includes(new Date(date).getUTCDay()) ? 'Evening' : 'Midday';
}

// What "Ate it" would record: the record may hold no planned dish, while the plan has one by now.
const plannedFor = (meal) => meal.planned ?? (meal.plan ? { dish: meal.plan, name: store.dishOf(meal.plan)?.name } : null);

// What a tick keeps of a dish, in one order whatever order the server sends it in.
const kept = (name, food, planned) => JSON.stringify([name, planned.name, planned.kcal ?? null,
  ...['kcal', 'protein', 'fibre', 'fat', 'carb'].map((k) => food?.[k] ?? null), Object.entries(food?.vitamins ?? {}).sort()]);

// A record that one tap on the circle would make again, `plan` being the dish the slot holds now.
export function plainTick(r, plan) {
  const dish = plan && store.dishOf(plan);
  return !!dish && r.state === 'eaten' && r.portion === 1 && r.dish === plan && r.planned?.dish === plan
    && kept(r.name, r.food, r.planned) === kept(dish.name, dish, dish);
}

export const openMeal = (date, slot) => show(date, slot, null);

// `id` is null for a new extra.
export const openExtra = (date, id) => show(date, null, id);

register('eaten', ([date, slot]) => openMeal(date, slot));
register('extra', ([date, id]) => openExtra(date, id === 'new' ? null : id));

function show(date, slot, id) {
  const route = slot ? `eaten/${date}/${slot}` : `extra/${date}/${id ?? 'new'}`;
  const day = () => store.eatenDay(date);
  const row = () => day().rows.find((r) => r.slot === slot);
  const recordNow = () => (slot ? row()?.record : day().extras.find((x) => x.id === id)?.record) ?? null;
  const { when, open } = day();
  const first = recordNow();
  // A day ahead is not recorded, and one too far back no longer is.
  if (when === 'ahead' ? !row()?.plan : !open || (slot ? !row() : id && !first)) {
    // A reload or Forward can land on the address of a sheet with nothing left to show.
    if (store.parseHash(location.hash).route === route) history.back();
    return;
  }

  const planAtOpen = slot ? plannedFor(row()) : null;
  const other = first && (first.state === 'eaten' && (!slot || first.dish !== planAtOpen?.dish));
  let mode = !slot || when === 'ahead' ? 'else' : first?.state === 'skipped' ? 'skip' : other ? 'else' : 'as';
  let picked = other ? first.dish : null;
  let who = 'me';
  let sending = false;
  let still = false; // on its way out, so it keeps the look it was left with

  const control = (options, value, label, set) => {
    const el = segmented({ options, value, onchange: (v) => { set?.(v); draw(); } });
    el.setAttribute('aria-label', label);
    return el;
  };
  // Folds away rather than vanishing, so the sheet grows and shrinks smoothly.
  const fold = (...kids) => h('div.eat-fold', h('div', h('div', kids)));
  const unfold = (el, on) => el.classList.toggle('off', !on);

  const planned = h('p.eat-note');
  // With nothing planned there is no "it" to have eaten.
  const ways = [planAtOpen && { value: 'as', label: 'Ate it' }, { value: 'else', label: 'Other' }, { value: 'skip', label: 'Skipped' }].filter(Boolean);
  const modes = control(ways, mode, 'What you ate', (v) => { mode = v; });
  const whom = control([{ value: 'me', label: 'Just me' }, { value: 'all', label: 'Everyone' }], who, 'For whom', (v) => { who = v; });
  const sizeBox = h('div');
  let size;
  const newSize = (value) => sizeBox.replaceChildren(size = control(SIZES, value, 'Size'));
  newSize((other && !first.dish && SIZE_OF[first.food.kcal]) || '');
  // A size was chosen for the words then in the box, and a control cannot be put back to none chosen.
  const forgetSize = () => { if (size.value) newSize(''); };
  let searching = false; // back in the search box since the last dish was picked
  const portion = control(PORTIONS, first?.portion ?? 1, 'My portion');
  const sizeName = h('span.label');
  const input = h('input.input', {
    value: other && !first.dish ? first.name : '', maxlength: LIMITS.name, autocomplete: 'off', 'aria-label': 'What it was',
    onfocus: () => seek(),
    onclick: () => seek(), // a box that kept the focus through a pick gives no focus event
    onbeforeinput: () => { if (input.selectionStart === 0 && input.selectionEnd === input.value.length) forgetSize(); },
    oninput: () => { picked = null; searching = true; if (!input.value.trim()) forgetSize(); draw(); },
    onkeydown: (e) => {
      if (e.key !== 'Enter') return;
      e.preventDefault();
      if (!save.disabled) submit();
      // No size yet: left in the box, a phone's keyboard would stay up over the sizes.
      else if (input.value.trim() && !size.value) sheet.el.focus({ preventScroll: true });
    },
  });
  const seek = () => { searching = true; draw(); };
  const list = h('div.eat-list');
  const none = h('p.eat-note', 'No dish by that name');
  const save = h('button.btn.primary.block', { type: 'button', onclick: () => submit() });
  const drop = h('button.btn.quiet.block', { type: 'button', onclick: () => remove() });

  const whomFold = fold(whom);
  const sizeFold = fold(h('div.eat-size', sizeName, sizeBox));
  // A fixed height while searching, so that the search box holds still as matches come and go.
  const elseBox = h('div.eat-else', input, list, none, sizeFold);
  const elseFold = fold(elseBox);
  const portionFold = fold(h('div.eat-size.eat-portion', h('span.label', 'My portion'), portion));
  modes.hidden = !slot || when === 'ahead';

  // The search area goes between a fixed height and its content's own, which CSS cannot animate.
  let shape = '';
  function glide(from, to) {
    if (to === shape) return;
    shape = to;
    for (const a of elseBox.getAnimations?.() ?? []) a.cancel();
    if (!from || matchMedia('(prefers-reduced-motion: reduce)').matches) return;
    // The sizes may still be folding away, and at rest they take no room.
    const height = elseBox.getBoundingClientRect().height - (to === 'rest' ? sizeFold.getBoundingClientRect().height : 0);
    elseBox.animate([{ height: `${from}px` }, { height: `${height}px` }], { duration: 250, easing: getComputedStyle(elseBox).getPropertyValue('--ease-push') });
  }

  const buttons = new Map(); // dish id -> its row in the list, built once
  function dishButton(d) {
    if (!buttons.has(d.id)) {
      const name = h('span');
      const kcal = h('small');
      const tick = h('span.eat-tick', icon('check'));
      const el = h('button.eat-pick', { type: 'button', onclick: () => {
        picked = picked === d.id ? null : d.id;
        searching = false;
        // Typing into a box left focused would otherwise start in the folded layout.
        if (document.activeElement === input) sheet.el.focus({ preventScroll: true });
        draw();
      } }, name, kcal, tick);
      buttons.set(d.id, { el, name, kcal, tick });
    }
    const b = buttons.get(d.id);
    b.name.textContent = d.name;
    b.kcal.textContent = d.kcal == null ? '' : `${fmt(d.kcal)} kcal`;
    b.kcal.hidden = picked === d.id;
    b.tick.hidden = picked !== d.id;
    b.el.setAttribute('aria-pressed', String(picked === d.id));
    return b.el;
  }

  const shared = () => when === 'ahead' || (whom.value === 'all' && mode === 'else' && !whomFold.classList.contains('off'));

  // The dishes to choose from. The planned one is "Ate it", so it is not something else.
  function choices(record) {
    const without = !slot ? null : shared() ? row()?.plan : row() && plannedFor(row())?.dish;
    const dishes = store.getState().snapshot.dishes.filter((d) => !d.removed && d.id !== without);
    // A recorded dish stays on offer after it has left the menu.
    if (record?.dish && record.dish !== without && !dishes.some((d) => d.id === record.dish)) {
      dishes.unshift({ id: record.dish, name: record.name, kcal: record.food?.kcal ?? null });
    }
    return dishes;
  }

  function draw() {
    if (still) return;
    if (sending) return void (save.disabled = true);
    const record = recordNow();
    const meal = slot && row();
    const height = elseBox.getBoundingClientRect().height; // before anything in it changes
    const offered = !!meal && day().when === 'today' && !record && !!meal.plan;
    // Left open, Save would now record for one person what was chosen for everyone.
    if (mode === 'else' && whom.value === 'all' && !offered) {
      leave();
      return toast('Not saved: it was changed elsewhere first', { refusal: true });
    }
    // Taken away on another screen while this one was open.
    if (slot ? !meal : id && !record) return sheet?.close();
    const was = slot ? plannedFor(meal) : null;
    planned.textContent = was ? `Planned: ${was.name}` : '';
    planned.hidden = !was;
    unfold(whomFold, offered && mode === 'else');
    const all = shared();
    const dishes = choices(record);
    if (picked && !dishes.some((d) => d.id === picked)) picked = null;
    const typed = input.value.trim();
    const found = picked ? dishes.filter((d) => d.id === picked) : matching(dishes, input.value);

    input.setAttribute('placeholder', all ? 'Search dishes' : 'Search, or type what it was');
    sizeName.textContent = `“${typed}”, about how big`;
    reconcile(list, found.map(dishButton));
    list.hidden = !found.length;
    list.classList.toggle('long', found.length > 2);
    none.hidden = !all || !!found.length;
    unfold(elseFold, mode === 'else');
    unfold(sizeFold, !picked && !!typed && !all);
    unfold(portionFold, !all && (mode === 'as' || (mode === 'else' && !!picked)));
    const resting = !!picked && !searching;
    const short = !all && !!picked; // gives up the room the portion takes below
    elseBox.classList.toggle('picked', short);
    elseBox.classList.toggle('rest', resting);
    glide(height, resting ? 'rest' : short ? 'short' : 'tall');
    drop.hidden = !record;
    drop.textContent = !slot ? 'Remove' : meal.plan ? 'Back to the plan' : 'Clear';
    save.textContent = !slot && !id ? 'Add' : all ? 'Change the plan' : 'Save';
    save.disabled = mode === 'else' && !picked && (all || !typed || !size.value);
  }

  const leave = () => {
    still = true;
    sheet.close();
  };

  // Says how a change to the records went. What could not be made leaves the sheet open.
  function done(make, message) {
    // Saving over what another screen has recorded since the sheet opened would lose it.
    if (recordNow()?.mark !== first?.mark) {
      leave();
      return toast('Not saved: it was changed elsewhere first', { refusal: true });
    }
    const plan = row()?.plan;
    still = true;
    const result = make();
    if (result.blocked || !result.recordIds) {
      still = false;
      return result.blocked ? store.blocked() : toast('Not saved');
    }
    leave();
    // The message below goes up before the answer is in.
    result.saved.then((ok) => { if (!ok && store.isRecordUnsaved(result.recordIds[0])) reword(message, 'Not saved'); });
    const old = result.before[0];
    const undo = () => {
      const undone = result.undo();
      if (undone.blocked) store.blocked();
      else if (undone.queued) toast('Not saved');
    };
    toast(result.queued ? 'Not saved' : message, old && !plainTick(old, plan) ? { action: { label: 'Undo', onclick: undo } } : { passing: !result.queued });
  }

  async function submit() {
    if (shared()) {
      const meal = row();
      sending = true;
      draw();
      await putOnPlan(date, slot, picked, meal.plan, 'Plan changed for everyone', leave);
      sending = false;
      return draw();
    }
    const name = input.value;
    const what = mode === 'skip' ? { skipped: true }
      : mode === 'as' ? { portion: portion.value }
        : picked ? { dish: picked, portion: portion.value } : { name, size: size.value };
    if (!slot) return done(() => (id ? store.changeExtra(id, what) : store.addExtra(date, what)), id ? 'Changed' : 'Added');
    const message = mode === 'skip' ? 'Skipped' : recordNow() ? 'Changed' : 'Marked';
    return done(() => store.recordMeal(date, slot, what), message);
  }

  function remove() {
    if (slot) done(() => store.clearMeal(date, slot), row()?.plan ? 'Back to the plan' : 'Cleared');
    else done(() => store.removeExtra(id), 'Removed');
  }

  const weekday = store.dayOf(date).weekday;
  const title = slot ? `${mealName(date, slot)}, ${weekday}` : id ? `Extra, ${weekday}` : 'Something extra';
  let sheet = null;
  draw();
  const unsubscribe = store.subscribe(() => draw());
  sheet = openSheet({
    title, route, onClose: unsubscribe,
    body: [planned, h('div.eat-form', modes, whomFold, elseFold, portionFold, save, drop)],
  });
  sheet.el.classList.add('eat-sheet');
  // Into the sheet without raising a phone's keyboard; after it has slid in, or it could not take focus.
  sheet.el.setAttribute('tabindex', '-1');
  setTimeout(() => { if (!sheet.el.contains(document.activeElement)) sheet.el.focus({ preventScroll: true }); }, 480);
}
