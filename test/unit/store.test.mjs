import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const example = JSON.parse(readFileSync(new URL('../../internal/planner/testdata/snapshot.json', import.meta.url), 'utf8'));
const snapshot = (revision = example.revision, change) => {
  const s = { ...structuredClone(example), revision };
  change?.(s);
  return s;
};

const settle = () => new Promise((r) => setImmediate(r));
const failure = (kind, more) => Object.assign(new Error(kind), { kind, ...more });

// A source the test answers by hand: every call waits until it is told what came back.
function fakeSource() {
  const source = {
    loads: [],
    sends: [],
    stopped: false,
    load: () => new Promise((resolve, reject) => source.loads.push({ resolve, reject })),
    send: (command, patch) => new Promise((resolve, reject) => source.sends.push({ command, patch, resolve, reject })),
    listen(revision, online) {
      source.revision = revision;
      source.online = online;
      return () => { source.stopped = true; };
    },
  };
  return source;
}

let copies = 0;
// A store of its own, with its first snapshot in unless there is none to give.
async function open(first = snapshot()) {
  globalThis.window = new EventTarget();
  globalThis.location = { hash: '' };
  const store = await import(`../../app/js/store.js?${++copies}`);
  const source = fakeSource();
  const emitted = { count: 0 };
  const notices = [];
  store.subscribe(() => { emitted.count++; });
  store.onNotice((n) => notices.push(n));
  const loaded = store.start(source);
  if (first) {
    source.loads[0].resolve(first);
    await loaded;
  }
  emitted.count = 0;
  return { store, source, emitted, notices, st: store.getState() };
}

// A newer snapshot announced and fetched.
async function arrive(source, next) {
  const at = source.loads.length;
  source.revision(next.revision);
  source.loads[at].resolve(next);
  await settle();
}

const row = (st, key) => st.snapshot.shop.find((r) => r.row === key);
const press = (type) => window.dispatchEvent(Object.assign(new Event(type), { pointerId: 1 }));

test('a change of route alone redraws nothing', async () => {
  const { emitted } = await open();
  location.hash = '#shop';
  window.dispatchEvent(new Event('hashchange'));
  assert.equal(emitted.count, 0);
});

test('a change is shown at once and stays shown over a newer snapshot that does not hold it yet', async () => {
  const { store, source, st } = await open();
  store.toggleTick('r-beef');
  assert.equal(row(st, 'r-beef').ticked, true);
  await arrive(source, snapshot(43, (s) => { s.shop[0].amount = '2'; }));
  assert.deepEqual([row(st, 'r-beef').amount, row(st, 'r-beef').ticked], ['2', true]);
});

test('a tick says how much was seen, with its unit', async () => {
  const { store, source } = await open();
  store.toggleTick('r-beef');
  assert.deepEqual(source.sends[0].command.args, { row: 'r-beef', amount: '1.5 kg' });
});

test('commands go one at a time, in order', async () => {
  const { store, source } = await open();
  store.toggleTick('r-beef');
  store.setTaste('d-plov', 'love');
  assert.equal(source.sends.length, 1);
  source.sends[0].resolve(snapshot(43));
  await settle();
  assert.deepEqual(source.sends.map((s) => s.command.type), ['shop.tick', 'taste.set']);
});

test('a command that did not arrive stays not saved and is sent again as it was', async () => {
  const { store, source, st } = await open();
  store.toggleTick('r-beef');
  const sent = structuredClone(source.sends[0].command);
  source.sends[0].reject(failure('unreachable'));
  await settle();
  assert.equal(store.isUnsaved('tick:r-beef'), true);
  assert.equal(row(st, 'r-beef').ticked, true);

  assert.deepEqual(store.toggleTick('r-beef').queued, true);
  assert.equal(source.sends.length, 1, 'a later press waits behind it');

  const { done } = store.retry();
  assert.deepEqual(source.sends[1].command, sent);
  source.sends[1].resolve(snapshot(43, (s) => { s.shop[0].ticked = true; }));
  await settle();
  source.sends[2].resolve(snapshot(44));
  assert.deepEqual(await done, { ok: true, saved: 2, pending: 0 });
  assert.equal(source.sends[2].command.type, 'shop.untick');
  assert.equal(st.unsaved.length, 0);
});

test('a refused command is dropped for good and the server\'s snapshot shown', async () => {
  const { store, source, st, notices } = await open();
  store.toggleTick('r-beef');
  source.sends[0].reject(failure('refused', { code: 'changed', snapshot: snapshot(42) }));
  await settle();
  assert.equal(row(st, 'r-beef').ticked, false);
  assert.equal(st.unsaved.length, 0);
  assert.deepEqual(notices.map((n) => n.kind), ['refused']);
  await store.retry().done;
  assert.equal(source.sends.length, 1);
});

test('a refusal without a snapshot fetches one and goes on with the next command', async () => {
  const { store, source } = await open();
  store.toggleTick('r-beef');
  store.setTaste('d-plov', 'love');
  source.sends[0].reject(failure('refused'));
  await settle();
  assert.equal(source.loads.length, 2);
  assert.equal(source.sends[1].command.type, 'taste.set');
});

test('a sign-in that ran out asks for a reload and stops listening', async () => {
  const { store, source, st, notices } = await open();
  store.toggleTick('r-beef');
  source.sends[0].reject(failure('expired'));
  await settle();
  assert.equal(st.expired, true);
  assert.equal(source.stopped, true);
  assert.deepEqual(notices.map((n) => n.kind), ['expired']);
  assert.equal(store.isUnsaved('tick:r-beef'), true);
  assert.equal(store.toggleTick('r-coffee').blocked, true);
});

test('a revision already held or older changes nothing', async () => {
  const { source, st, emitted } = await open();
  source.revision(42);
  assert.equal(source.loads.length, 1);
  await arrive(source, snapshot(43, (s) => { s.shop = []; }));
  emitted.count = 0;
  source.online(true);
  source.loads.at(-1).resolve(snapshot(41));
  await settle();
  assert.equal(st.snapshot.shop.length, 0);
  assert.equal(emitted.count, 0);
});

test('one fetch is on its way at a time and at most one waits', async () => {
  const { source } = await open();
  source.revision(43);
  source.revision(44);
  source.revision(45);
  assert.equal(source.loads.length, 2);
  source.loads[1].resolve(snapshot(43));
  await settle();
  assert.equal(source.loads.length, 3);
});

test('a slice that did not change stays the same object', async () => {
  const { source, st } = await open();
  const { dishes, days } = st.snapshot;
  const { lists, stock } = st;
  await arrive(source, snapshot(43, (s) => { s.shop = []; }));
  assert.equal(st.snapshot.dishes, dishes);
  assert.equal(st.snapshot.days, days);
  assert.equal(st.lists, lists);
  assert.equal(st.stock, stock);
});

test('a snapshot waits for a press to deliver its click', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const { source, st } = await open();
  press('pointerdown');
  await arrive(source, snapshot(43, (s) => { s.shop = []; }));
  assert.notEqual(st.snapshot.shop.length, 0);
  press('pointerup');
  assert.notEqual(st.snapshot.shop.length, 0, 'the click is still to come');
  press('click');
  t.mock.timers.tick(1);
  assert.equal(st.snapshot.shop.length, 0);
});

test('a press that brings no click lets the snapshot through', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const { source, st } = await open();
  press('pointerdown');
  await arrive(source, snapshot(43, (s) => { s.shop = []; }));
  press('pointerup');
  t.mock.timers.tick(500);
  assert.equal(st.snapshot.shop.length, 0);
});

test('a hold that is never released delays a snapshot no longer than two seconds', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const { store, source, st } = await open();
  store.hold();
  await arrive(source, snapshot(43, (s) => { s.shop = []; }));
  t.mock.timers.tick(1999);
  assert.notEqual(st.snapshot.shop.length, 0);
  t.mock.timers.tick(1);
  assert.equal(st.snapshot.shop.length, 0);
});

test('a confirmed change does not flicker back while its snapshot is held', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const { store, source, st } = await open();
  store.hold();
  store.toggleTick('r-beef');
  source.sends[0].resolve(snapshot(43, (s) => { s.shop[0].ticked = true; }));
  await settle();
  assert.equal(row(st, 'r-beef').ticked, true);
  store.release();
  assert.equal(row(st, 'r-beef').ticked, true);
  assert.equal(st.snapshot.revision, 43);
});

test('a meal someone else changed is marked, and the days my own plan filled are not', async () => {
  const { store, source, st } = await open();
  const filled = (s) => { s.days[18].meals = [{ slot: 'main', dish: 'd-plov' }]; };
  store.send('plan.fill', { dates: ['2030-03-17'] });
  source.sends[0].resolve(snapshot(43, filled));
  await settle();
  assert.deepEqual(st.changedMeals, []);
  store.send('plan.fill', { dates: ['2030-03-18'] });
  await arrive(source, snapshot(44, (s) => { filled(s); s.days[19].meals = [{ slot: 'main', dish: 'd-plov' }]; }));
  assert.deepEqual(st.changedMeals, [], 'word of my own change may come before its answer');
  await arrive(source, snapshot(45, (s) => { filled(s); s.days[19].meals = [{ slot: 'main', dish: 'd-plov' }]; s.days[14].meals[0].dish = 'd-bread'; }));
  assert.deepEqual(st.changedMeals, ['m-2030-03-13-breakfast']);
});

test('today and the week come from the snapshot and start on the person\'s day', async () => {
  const { store, source } = await open();
  assert.equal(store.today(), '2030-03-13');
  assert.equal(store.week()[0].date, '2030-03-11');
  assert.equal(store.week(1)[0].date, '2030-03-18');
  assert.equal(store.week(5), null);
  await arrive(source, snapshot(43, (s) => { s.me.settings.weekStart = 'sunday'; }));
  assert.equal(store.week()[0].date, '2030-03-10');
});

test('a person with no targets and a dish with no figures break no calculation', async () => {
  const { store, st } = await open(snapshot(42, (s) => {
    s.me = { ...s.me, id: 'p-robin', body: null, overrides: { kcal: null, protein: null, fibre: null } };
  }));
  assert.equal(st.me, 'p-robin');
  assert.deepEqual(store.targets(), { kcal: null, proteinG: null, fibreG: null });
  assert.equal(store.goalsOf(), undefined);
  assert.deepEqual(store.dayTotals('2030-03-20'), { kcal: 400, proteinG: 24, fibreG: 13, fatG: 8, carbG: 58, meals: 2 });
});

test('a screen that changes a kitchen item in place sends what differs', async () => {
  const { store, source, st } = await open();
  store.save({ kind: 'stock', label: 'Rice' }, () => { st.stock.find((i) => i.id === 'k-rice').level = 'plenty'; });
  assert.deepEqual(source.sends[0].command.args, {
    id: 'k-rice', name: 'Rice', place: 'pantry', useSoon: false, kind: 'level', amount: null, unit: '', level: 'plenty',
  });
  assert.equal(source.sends[0].command.type, 'kitchen.update');
});

test('a send says afterwards whether it was saved', async () => {
  const { store, source } = await open();
  const first = store.setTaste('d-plov', 'love');
  source.sends[0].resolve(snapshot(43));
  assert.equal(await first.saved, true);
  const second = store.setTaste('d-plov', null);
  source.sends[1].reject(failure('unreachable'));
  assert.equal(await second.saved, false);
});

test('a failed first load says so, and trying again loads', async () => {
  const { store, source, st } = await open(null);
  source.loads[0].reject(failure('unreachable'));
  await settle();
  assert.equal(st.ready.plan, 'error');
  store.reload();
  source.loads[1].resolve(snapshot());
  await settle();
  assert.equal(st.ready.plan, true);
});
