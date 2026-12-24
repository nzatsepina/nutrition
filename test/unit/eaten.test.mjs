// The sheet of a meal and of an extra, over the real store with a source answered by hand.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { afterEach, beforeEach, test } from 'node:test';
import { body } from './page.mjs';

const store = await import('../../app/js/store.js');
const kit = await import('../../app/js/kit.js');
const { openMeal, openExtra } = await import('../../app/js/eaten.js');

const example = JSON.parse(readFileSync(new URL('../../internal/planner/testdata/snapshot.json', import.meta.url), 'utf8'));
const TODAY = example.today;
const PAST = '2030-03-11';
const AHEAD = '2030-03-15';

async function open(change) {
  const source = {
    sends: [],
    keeps: false,
    load: async () => {
      const s = structuredClone(example);
      for (const date of [PAST, TODAY, AHEAD]) s.days.find((d) => d.date === date).meals = [{ slot: 'main', dish: 'd-plov' }];
      s.eaten = [];
      change?.(s);
      return s;
    },
    send: (command) => new Promise((resolve, reject) => source.sends.push({ command, resolve, reject })),
    listen: (revision, online) => { Object.assign(source, { heard: revision, online }); return () => {}; },
  };
  await store.start(source);
  return source;
}

const record = (over) => ({
  id: `${TODAY}:main`, date: TODAY, slot: 'main', mark: 'm1', state: 'eaten', dish: 'd-plov', name: 'Plov', portion: 1,
  food: { kcal: 780, protein: null, fibre: null, fat: null, carb: null, vitamins: {} },
  planned: { dish: 'd-plov', name: 'Plov', kcal: 780 }, ...over,
});

// What a tap on the circle records today for the planned dish.
const tick = (over) => {
  const { name, kcal, protein, fibre, fat, carb, vitamins } = example.dishes.find((d) => d.id === 'd-plov');
  return record({ name, food: { kcal, protein, fibre, fat, carb, vitamins }, planned: { dish: 'd-plov', name, kcal }, ...over });
};

const sheet = () => body.querySelectorAll('.bsheet').filter((el) => !el.inert).at(-1);
const shown = (el) => !el.hidden && !el.classList.contains('off') && (!el.parent || shown(el.parent));
const buttons = () => sheet().querySelectorAll('button').filter(shown);
const button = (text) => buttons().find((b) => b.textContent === text);
const press = (text) => { const b = button(text); assert.ok(b, `no button "${text}"`); b.click(); };
const picks = () => sheet().querySelectorAll('.eat-pick').filter(shown);
const pick = (name) => picks().find((b) => b.textContent.startsWith(name)).click();
const type = (value) => sheet().querySelector('input').type(value);
const toasts = () => body.querySelectorAll('.toast').filter((t) => !t.inert);
const said = () => toasts().map((t) => t.textContent).join(' ');
const undo = () => toasts().at(-1)?.querySelector('.toast-action');
const sent = (source) => source.sends.map((s) => s.command);
const settle = () => new Promise((r) => setImmediate(r));

beforeEach((t) => t.mock.timers.enable({ apis: ['setTimeout'] }));
afterEach(() => {
  for (const el of body.querySelectorAll('.bsheet')) el.querySelector('[aria-label="Close"]').click();
  for (const el of [...body.querySelectorAll('.bsheet'), ...body.querySelectorAll('.scrim'), ...body.querySelectorAll('.toast')]) el.remove();
});

test('each choice on a meal records what it says', async () => {
  const choices = [
    [() => press('1½'), { state: 'eaten', dish: 'd-plov', portion: 1.5 }],
    [() => { press('Other'); pick('Borscht'); press('½'); }, { state: 'eaten', dish: 'd-borscht', portion: 0.5 }],
    [() => { press('Other'); type('  cake   slice '); press('Large'); }, { state: 'eaten', dish: null, name: 'cake slice', portion: 1, kcal: 900 }],
    [() => press('Skipped'), { state: 'skipped', dish: 'd-plov', portion: 1 }],
  ];
  for (const [choose, want] of choices) {
    const source = await open();
    openMeal(PAST, 'main');
    choose();
    press('Save');
    const [{ type: command, args }] = sent(source);
    assert.equal(command, 'eaten.put');
    const got = { ...args, kcal: args.food?.kcal };
    for (const [key, value] of Object.entries(want)) assert.equal(got[key], value, key);
  }
});

test('"Back to the plan" removes a record, and Undo brings back one that held more than a tick', async () => {
  const source = await open((s) => { s.eaten = [record({ portion: 2 })]; });
  openMeal(TODAY, 'main');
  press('Back to the plan');
  assert.equal(sent(source)[0].type, 'eaten.remove');
  undo().click();
  assert.equal(store.eatenDay(TODAY).rows[0].record.portion, 2);
});

test('no Undo where there was nothing, or only a plain tick', async () => {
  for (const eaten of [[], [tick()]]) {
    await open((s) => { s.eaten = structuredClone(eaten); });
    openMeal(TODAY, 'main');
    press('Skipped');
    press('Save');
    assert.ok(said());
    assert.equal(undo(), null);
  }
});

test('a save\'s plain word is not held back behind an Undo to be said late', async (t) => {
  await open((s) => { s.eaten = [record({ portion: 2 })]; });
  openMeal(TODAY, 'main');
  press('Back to the plan');
  openMeal(PAST, 'main');
  press('Save');
  t.mock.timers.tick(5000);
  await settle();
  assert.doesNotMatch(said(), /Marked/);
});

test('newly typed food has no size chosen, and cannot be saved until one is', async () => {
  const source = await open();
  openMeal(PAST, 'main');
  press('Other');
  type('cur');
  assert.deepEqual(['Small', 'Medium', 'Large'].filter((s) => button(s).getAttribute('aria-checked') === 'true'), []);
  assert.equal(button('Save').disabled, true);
  press('Large');
  type('curry');
  assert.equal(button('Large').getAttribute('aria-checked'), 'true');
  assert.equal(button('Save').disabled, false);
  type('');
  assert.equal(button('Save').disabled, true);
  assert.equal(sent(source).length, 0);
});

test('Enter on typed words with no size chosen leaves the box', async () => {
  const source = await open();
  openExtra(PAST, null);
  const input = sheet().querySelector('input');
  input.focus();
  type('cake');
  for (const fn of input.listeners.keydown) fn({ key: 'Enter', preventDefault() {} });
  assert.notEqual(document.activeElement, input);
  assert.equal(sent(source).length, 0);
});

test('a size does not carry over to words that replace the ones it was chosen for', async () => {
  await open();
  openExtra(PAST, null);
  const input = sheet().querySelector('input');
  const chosen = () => ['Small', 'Medium', 'Large'].filter((s) => button(s).getAttribute('aria-checked') === 'true');
  const replaced = [
    () => { type(''); type('apple'); },
    () => { // all of it selected and typed over, so the box is never seen empty
      Object.assign(input, { selectionStart: 0, selectionEnd: input.value.length });
      for (const fn of input.listeners.beforeinput ?? []) fn({ target: input });
      type('apple');
    },
  ];
  for (const replace of replaced) {
    Object.assign(input, { selectionStart: 4, selectionEnd: 4 });
    type('cake');
    press('Large');
    replace();
    assert.deepEqual(chosen(), []);
    assert.equal(button('Add').disabled, true);
  }
});

test('a typed name is no longer than a dish name may be', async () => {
  await open();
  openExtra(PAST, null);
  assert.equal(sheet().querySelector('input').getAttribute('maxlength'), '120');
});

test('"Everyone" is offered only for something else on an unmarked meal of today', async () => {
  const offered = async (date, eaten = []) => {
    await open((s) => { s.eaten = eaten; });
    openMeal(date, 'main');
    assert.equal(button('Everyone'), undefined, 'not before something else is chosen');
    press('Other');
    const found = !!button('Everyone');
    press('Ate it');
    assert.equal(button('Everyone'), undefined);
    return found;
  };
  assert.equal(await offered(TODAY), true);
  assert.equal(await offered(PAST), false);
  assert.equal(await offered(TODAY, [record()]), false);
  openExtra(TODAY, null);
  assert.equal(button('Everyone'), undefined);
});

test('a day ahead only puts another household dish on the plan', async () => {
  const source = await open();
  openMeal(AHEAD, 'main');
  for (const text of ['Ate it', 'Skipped', 'Everyone', '1½']) assert.equal(button(text), undefined, text);
  assert.equal(button('Change the plan').disabled, true);
  type('cake');
  assert.equal(button('Small'), undefined);
  assert.equal(button('Change the plan').disabled, true, 'typed text is no dish');
  type('');
  assert.deepEqual(picks().map((b) => b.textContent.replace(/\d.*/, '')), ['Apple porridge', 'Borscht', 'Bread and cheese', 'Lentil soup']);
  pick('Borscht');
  press('Change the plan');
  assert.deepEqual(sent(source).map((c) => [c.type, c.args]), [['meal.put', { date: AHEAD, slot: 'main', dish: 'd-borscht', was: 'd-plov' }]]);
});

async function everyone() {
  const source = await open();
  openMeal(TODAY, 'main');
  press('Other');
  press('Everyone');
  pick('Borscht');
  press('Change the plan');
  return source;
}

test('the plan is called changed only once the server has it, and Undo puts it back', async () => {
  const source = await everyone();
  assert.equal(said(), '');
  assert.ok(sheet(), 'the sheet waits for the answer');
  source.sends[0].resolve({ snapshot: { ...store.getState().snapshot, revision: example.revision + 1 } });
  await settle();
  assert.match(said(), /Plan changed for everyone/);
  assert.equal(sheet(), undefined);
  assert.deepEqual(sent(source).map((c) => c.type), ['meal.put'], 'nothing is recorded');
  undo().click();
  assert.deepEqual([sent(source)[1].args.dish, sent(source)[1].args.was], ['d-plov', 'd-borscht']);
});

test('a refused change of the plan says nothing changed and leaves the sheet', async () => {
  const source = await everyone();
  const snapshot = { ...structuredClone(store.getState().snapshot), revision: example.revision + 1 };
  source.sends[0].reject(Object.assign(new Error('changed'), { kind: 'refused', code: 'changed', snapshot }));
  await settle();
  assert.doesNotMatch(said(), /Plan changed/);
  assert.ok(sheet());
});

test('offline the plan is left alone, while a record is kept to be sent', async () => {
  const source = await open();
  source.online(false);
  openMeal(TODAY, 'main');
  press('Other');
  press('Everyone');
  pick('Borscht');
  press('Change the plan');
  await settle();
  assert.equal(store.eatenDay(TODAY).rows[0].dish, 'd-plov');
  assert.equal(store.getState().unsaved.length, 0);
  assert.ok(sheet());
  press('Just me');
  press('Save');
  assert.equal(sheet(), undefined);
  assert.equal(store.eatenDay(TODAY).rows[0].dish, 'd-borscht');
  assert.equal(store.eatenDay(TODAY).rows[0].unsaved, true);
});

test('an extra is added with a size, changed to a dish and removed with Undo', async () => {
  await open();
  const extras = () => store.eatenDay(TODAY).extras.map((x) => [x.name, x.record.portion, x.record.food.kcal]);
  openExtra(TODAY, null);
  assert.equal(button('Add').disabled, true);
  type('Toffee');
  press('Small');
  press('Add');
  assert.deepEqual(extras(), [['Toffee', 1, 300]]);
  const [{ id }] = store.eatenDay(TODAY).extras;

  openExtra(TODAY, id);
  assert.equal(sheet().querySelector('input').value, 'Toffee');
  assert.equal(button('Small').getAttribute('aria-checked'), 'true');
  type('');
  pick('Lentil');
  press('2');
  press('Save');
  assert.deepEqual(extras(), [['Lentil soup', 2, 400]]);

  openExtra(TODAY, id);
  press('Remove');
  assert.deepEqual(extras(), []);
  undo().click();
  assert.deepEqual(extras(), [['Lentil soup', 2, 400]]);
});

test('a record of a dish since removed keeps it picked, with its own figures', async () => {
  const source = await open((s) => { s.eaten = [record({ dish: 'd-toast-old', name: 'Avocado toast' })]; });
  openMeal(TODAY, 'main');
  assert.deepEqual(picks().map((b) => [b.textContent.replace(/\d.*/, ''), b.getAttribute('aria-pressed')]), [['Avocado toast', 'true']]);
  press('2');
  press('Save');
  assert.deepEqual([sent(source)[0].args.dish, sent(source)[0].args.food.kcal], ['d-toast-old', 780]);
});

test('a removed dish that a record names is not offered to choose', async () => {
  await open((s) => {
    s.dishes.push({ ...s.dishes[0], id: 'd-gone', name: 'Aspic', removed: true });
    s.eaten = [record({ dish: 'd-gone', name: 'Aspic' })];
  });
  for (const openSheetOf of [() => openExtra(TODAY, null), () => openMeal(PAST, 'main')]) {
    openSheetOf();
    type('Aspic');
    assert.deepEqual(picks().filter((b) => b.textContent.startsWith('Aspic')), []);
  }
});

test('a record where nothing is planned can be resized, skipped and cleared, with no word of a plan', async () => {
  const unplanned = async (over) => {
    const source = await open((s) => {
      s.days.find((d) => d.date === TODAY).meals = [];
      s.eaten = [record({ planned: null, ...over })];
    });
    openMeal(TODAY, 'main');
    assert.doesNotMatch(sheet().textContent, /Planned|the plan/);
    assert.equal(button('Ate it'), undefined);
    return source;
  };

  let source = await unplanned();
  press('2');
  press('Save');
  assert.deepEqual([sent(source)[0].args.dish, sent(source)[0].args.portion, sent(source)[0].args.planned], ['d-plov', 2, null]);

  source = await unplanned();
  press('Skipped');
  press('Save');
  assert.equal(sent(source)[0].args.state, 'skipped');

  source = await unplanned({ state: 'skipped', dish: null, name: '', food: null });
  press('Other');
  pick('Borscht');
  press('Save');
  assert.equal(sent(source)[0].args.dish, 'd-borscht');

  source = await unplanned();
  press('Clear');
  assert.equal(sent(source)[0].type, 'eaten.remove');
});

test('a sheet set for Everyone closes with a word once Everyone is no longer offered', async () => {
  const gone = [
    (s) => { s.today = AHEAD; }, // midnight has passed
    (s) => { s.days.find((d) => d.date === TODAY).meals = []; },
  ];
  for (const change of gone) {
    const source = await open();
    openMeal(TODAY, 'main');
    press('Other');
    press('Everyone');
    const load = source.load;
    source.load = async () => { const s = await load(); s.revision += 1; change(s); return s; };
    source.heard();
    await settle();
    assert.equal(sheet(), undefined);
    assert.match(said(), /changed elsewhere/);
    for (const el of body.querySelectorAll('.toast')) el.remove();
  }
});

test('a sheet does not save over a record that changed after it was opened', async () => {
  for (const [before, act] of [[[record()], () => { press('2'); press('Save'); }], [[record()], () => press('Back to the plan')], [[], () => { press('Skipped'); press('Save'); }]]) {
    const source = await open((s) => { s.eaten = structuredClone(before); });
    openMeal(TODAY, 'main');
    store.recordMeal(TODAY, 'main', { portion: 0.5 }); // as another screen would
    act();
    assert.match(said(), /changed elsewhere first/);
    assert.equal(sent(source).length, 1);
    assert.equal(store.eatenDay(TODAY).rows[0].record.portion, 0.5);
    assert.equal(sheet(), undefined);
    for (const el of body.querySelectorAll('.toast')) el.remove();
  }
});

test('clearing a tick that a tap could not bring back offers Undo', async () => {
  await open((s) => {
    s.days.find((d) => d.date === TODAY).meals = [];
    s.eaten = [record()];
  });
  openMeal(TODAY, 'main');
  press('Clear');
  undo().click();
  assert.ok(store.eatenDay(TODAY).rows[0].record);
});

test('clearing a tick that a tap would now store differently offers Undo', async () => {
  const t = tick();
  const older = [
    { food: { ...t.food, kcal: 360 } },
    { food: { ...t.food, vitamins: { ...t.food.vitamins, C: 1 } } },
    { name: 'Old plov' },
    { planned: { ...t.planned, kcal: 360 } },
  ];
  for (const over of older) {
    await open((s) => { s.eaten = [tick(over)]; });
    openMeal(TODAY, 'main');
    press('Back to the plan');
    assert.ok(undo(), JSON.stringify(over));
    for (const el of body.querySelectorAll('.toast')) el.remove();
  }
});

test('with no connection a change is called not saved, and keeps its Undo', async () => {
  const source = await open();
  source.online(false);
  openExtra(TODAY, null);
  type('Toffee');
  press('Small');
  press('Add');
  assert.match(said(), /Not saved/);
  assert.equal(undo(), null);

  const [{ id }] = store.eatenDay(TODAY).extras;
  openExtra(TODAY, id);
  press('Remove');
  assert.match(toasts().at(-1).textContent, /Not saved/);
  const offered = undo();
  for (const el of body.querySelectorAll('.toast')) el.remove();
  offered.click();
  assert.equal(store.eatenDay(TODAY).extras.length, 1);
  assert.match(said(), /Not saved/);
});

async function failsToSend(eaten, act) {
  const source = await open((s) => { s.eaten = eaten; });
  openMeal(TODAY, 'main');
  act();
  source.sends[0].reject(new Error('unreachable'));
  await settle();
  assert.equal(toasts().length, 1);
  assert.match(said(), /^Not saved/);
}

test('a save that then fails to send is no longer called done', async () => {
  await failsToSend([], () => press('Save'));
});

test('a removal that then fails to send says so and keeps its Undo', async () => {
  await failsToSend([record({ portion: 2 })], () => press('Back to the plan'));
  assert.ok(undo());
});

test('the address of a sheet opens it again, and one with nothing to show is left', async (t) => {
  await open();
  for (const [route, title] of [[`eaten/${PAST}/main`, /Main meal/], [`extra/${TODAY}/new`, /Something extra/]]) {
    kit.open(route);
    assert.match(sheet()?.textContent ?? '', title);
    sheet().querySelector('[aria-label="Close"]').click();
  }
  const back = t.mock.method(history, 'back');
  t.after(() => { location.hash = ''; });
  location.hash = '#extra/2030-03-13/gone';
  kit.open('extra/2030-03-13/gone');
  assert.equal(back.mock.callCount(), 1);
});
