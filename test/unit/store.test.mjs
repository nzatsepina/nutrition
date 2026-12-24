import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { previewSource } from '../../preview/source.js';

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

// What the browser keeps between loads of the page.
function fakeStorage() {
  const kept = new Map();
  return {
    kept,
    get length() { return kept.size; },
    key: (i) => [...kept.keys()].reverse()[i] ?? null,
    getItem: (k) => kept.get(k) ?? null,
    setItem: (k, v) => { kept.set(k, String(v)); },
    removeItem: (k) => { kept.delete(k); },
  };
}

let copies = 0;
// A store of its own, with its first snapshot in unless there is none to give.
async function open(first = snapshot(), storage = fakeStorage()) {
  globalThis.window = new EventTarget();
  globalThis.document = Object.assign(new EventTarget(), { visibilityState: 'visible' });
  globalThis.location = { hash: '' };
  Object.defineProperty(globalThis, 'localStorage', { value: storage, configurable: true, writable: true });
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
  return { store, source, emitted, notices, storage, window: globalThis.window, document: globalThis.document, st: store.getState() };
}

// A newer snapshot announced and fetched.
async function arrive(source, next) {
  const at = source.loads.length;
  source.revision(next.revision, next.epoch);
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
  await arrive(source, snapshot(43, (s) => { s.shop[0].list = 'topup'; }));
  assert.deepEqual([row(st, 'r-beef').list, row(st, 'r-beef').ticked], ['topup', true]);
});

test('a tick does not show a row as bought once it asks for another amount', async () => {
  const { store, source, st } = await open();
  store.toggleTick('r-beef');
  await arrive(source, snapshot(43, (s) => { Object.assign(s.shop[0], { amount: '2', buy: '2 kg' }); }));
  assert.deepEqual([row(st, 'r-beef').amount, row(st, 'r-beef').ticked], ['2', false]);
});

test('how an item kept by level stands is left to the server', async () => {
  const { store, source, st } = await open();
  const rice = () => st.snapshot.kitchen.find((i) => i.id === 'k-rice');
  store.send('kitchen.update', { id: 'k-rice', level: 'plenty' });
  assert.deepEqual([rice().level, rice().standing], ['plenty', 'might-run-short']);
  source.sends[0].resolve(snapshot(43, (s) => { Object.assign(s.kitchen.find((i) => i.id === 'k-rice'), { level: 'plenty', standing: 'enough' }); }));
  await settle();
  assert.equal(rice().standing, 'enough');
});

test('a tick says how much was seen, with its unit', async () => {
  const { store, source } = await open();
  store.toggleTick('r-beef');
  assert.deepEqual(source.sends[0].command.args, { row: 'r-beef', amount: '1.5 kg' });
});

test('a tick names the pack the row says to buy, shows it bought at once, and an untick takes that back', async () => {
  const { store, source, st } = await open();
  store.toggleTick('r-lentils');
  assert.deepEqual(source.sends[0].command.args, { row: 'r-lentils', amount: '250 g' });
  assert.deepEqual([row(st, 'r-lentils').ticked, row(st, 'r-lentils').buy], [true, '250 g']);
  source.sends[0].resolve(snapshot(43, (s) => { Object.assign(s.shop[3], { ticked: true, amount: '250' }); }));
  await settle();
  store.toggleTick('r-lentils');
  assert.deepEqual([source.sends[1].command.type, row(st, 'r-lentils').ticked, row(st, 'r-lentils').buy], ['shop.untick', false, '250 g']);
});

test('a row somebody else has bought in part is not shown bought by a tick that saw the whole pack', async () => {
  const { store, source, st } = await open();
  store.toggleTick('r-lentils');
  await arrive(source, snapshot(43, (s) => { Object.assign(s.shop[3], { amount: '90', buy: '100 g' }); }));
  assert.deepEqual([row(st, 'r-lentils').ticked, row(st, 'r-lentils').buy], [false, '100 g']);
  // What is missing may be another amount and the pack for it still the same.
  await arrive(source, snapshot(44, (s) => { Object.assign(s.shop[3], { amount: '210', buy: '250 g' }); }));
  assert.equal(row(st, 'r-lentils').ticked, true);
});

test('a name is one for its singular and its plural, as the server has it', async () => {
  const { store } = await open();
  for (const [a, b, same] of [
    ['Egg', ' eggs', true], ['Carrot, sliced', 'Carrots, sliced', true], ['Tomato', 'Tomatoes', true], ['Strawberry', 'Strawberries', true],
    ['Cookie', 'Cookies', true], ['Radish', 'Radishes', true], ['Bay leaf', 'Bay  leaves', true], ['Watercress', 'Watercresses', true],
    ['Asparagus', 'Asparagu', false], ['Cassis', 'Cassi', false], ['S', '', false],
  ]) assert.equal(store.nameKey(a) === store.nameKey(b), same, `${a} and ${b}`);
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
  assert.deepEqual(await done, { ok: true, saved: 2, refused: 0, pending: 0 });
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
  source.revision(42, example.epoch);
  assert.equal(source.loads.length, 1);
  await arrive(source, snapshot(43, (s) => { s.shop = []; }));
  emitted.count = 0;
  source.revision();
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
  const { lists, kitchen } = st.snapshot;
  await arrive(source, snapshot(43, (s) => { s.shop = []; }));
  assert.equal(st.snapshot.dishes, dishes);
  assert.equal(st.snapshot.days, days);
  assert.equal(st.snapshot.lists, lists);
  assert.equal(st.snapshot.kitchen, kitchen);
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
  assert.equal(st.snapshot.me.id, 'p-robin');
  assert.deepEqual(store.targets(), { kcal: null, proteinG: null, fibreG: null });
  assert.deepEqual(store.eatenDay('2030-03-20').total, { kcal: 400, proteinG: 24, fibreG: 13, fatG: 8, carbG: 58 });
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

const unreachable = () => failure('unreachable');
// The commands kept in the browser, oldest first.
const kept = (storage) => [...storage.kept.keys()].sort().map((k) => JSON.parse(storage.kept.get(k)));
const leaving = (page) => {
  const e = new Event('beforeunload', { cancelable: true });
  page.dispatchEvent(e);
  return e.defaultPrevented;
};

test('a load that failed is tried again, ever more slowly, until it succeeds', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const { source, st } = await open();
  source.revision(43, example.epoch);
  source.loads[1].reject(unreachable());
  await settle();
  for (const [i, wait] of [1000, 2000, 4000, 8000, 16000, 32000, 60000, 60000].entries()) {
    t.mock.timers.tick(wait - 1);
    assert.equal(source.loads.length, i + 2, `no sooner than ${wait} ms`);
    t.mock.timers.tick(1);
    assert.equal(source.loads.length, i + 3, `again after ${wait} ms`);
    source.loads.at(-1).reject(unreachable());
    await settle();
  }
  t.mock.timers.tick(60000);
  source.loads.at(-1).resolve(snapshot(43, (s) => { s.shop = []; }));
  await settle();
  assert.equal(st.snapshot.shop.length, 0);
  const done = source.loads.length;
  t.mock.timers.tick(600000);
  assert.equal(source.loads.length, done);
});

test('a page that comes back into view loads again', async () => {
  const page = await open();
  page.document.visibilityState = 'hidden';
  page.document.dispatchEvent(new Event('visibilitychange'));
  assert.equal(page.source.loads.length, 1);
  page.document.visibilityState = 'visible';
  page.document.dispatchEvent(new Event('visibilitychange'));
  assert.equal(page.source.loads.length, 2);
});

test('a server started afresh is taken at a lower revision, and the old one\'s late answer is not', async () => {
  const { source, st } = await open();
  await arrive(source, snapshot(5, (s) => { s.epoch = 'another'; s.shop = []; }));
  assert.equal(st.snapshot.shop.length, 0);
  source.revision();
  source.loads.at(-1).resolve(snapshot(99));
  await settle();
  assert.equal(st.snapshot.shop.length, 0);
});

test('a command is kept before it is sent and goes again after the next load as it was', async () => {
  const first = await open();
  first.store.toggleTick('r-beef');
  first.store.setTaste('d-plov', 'love');
  assert.deepEqual(kept(first.storage).map((c) => c.type), ['shop.tick', 'taste.set']);
  const sent = structuredClone(first.source.sends[0].command);
  first.source.sends[0].reject(unreachable());
  await settle();

  const next = await open(snapshot(), first.storage);
  assert.deepEqual(next.source.sends[0].command, sent);
  assert.equal(row(next.st, 'r-beef').ticked, true);
  next.source.sends[0].resolve(snapshot(43));
  await settle();
  assert.equal(next.source.sends[1].command.type, 'taste.set');
  next.source.sends[1].reject(failure('refused', { code: 'invalid' }));
  await settle();
  assert.deepEqual(kept(first.storage), [], 'answered, well or not, is forgotten');
});

test('a command older than the server remembers is dropped with word of it, after a load or in an open page', async (t) => {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: Date.UTC(2030, 2, 13, 12) });
  const first = await open();
  first.store.toggleTick('r-beef');
  first.source.sends[0].reject(unreachable());
  await settle();
  t.mock.timers.setTime(Date.UTC(2030, 3, 12, 12));

  const next = await open(snapshot(), first.storage);
  assert.equal(next.source.sends.length, 0);
  assert.deepEqual(next.notices.map((n) => n.kind), ['refused']);
  assert.deepEqual(kept(first.storage), []);

  await first.store.retry().done;
  assert.equal(first.source.sends.length, 1);
  assert.deepEqual(first.notices.map((n) => n.kind), ['refused']);
  assert.equal(row(first.st, 'r-beef').ticked, false);
  first.store.setTaste('d-plov', 'love');
  assert.equal(first.source.sends.length, 2, 'later changes still go');
});

test('body details and targets are never kept, and leaving with them unsent warns', async () => {
  const page = await open();
  page.store.setTaste('d-plov', 'love');
  assert.equal(leaving(page.window), false, 'what is kept needs no warning');
  page.store.send('me.body', { weight: 61 });
  page.store.send('me.targets', { kcal: 1800, protein: null, fibre: null });
  assert.deepEqual(kept(page.storage).map((c) => c.type), ['taste.set']);
  assert.equal(leaving(page.window), true);
  for (let n = 0; n < 3; n++) {
    page.source.sends[n].resolve(snapshot(43 + n));
    await settle();
  }
  assert.equal(leaving(page.window), false);
});

test('another person on the device neither sees nor sends what the first one left', async () => {
  const first = await open();
  first.store.toggleTick('r-beef');
  const other = await open(snapshot(42, (s) => { s.me.id = 'p-robin'; }), first.storage);
  assert.equal(other.source.sends.length, 0);
  assert.equal(row(other.st, 'r-beef').ticked, false);
  other.store.setTaste('d-plov', 'love');
  assert.deepEqual(kept(first.storage).map((c) => c.type).sort(), ['shop.tick', 'taste.set']);
  assert.equal(first.storage.kept.size, 2);
});

test('nonsense in the browser\'s storage is passed over', async () => {
  const first = await open();
  first.store.toggleTick('r-beef');
  const [key] = first.storage.kept.keys();
  for (const nonsense of ['{', '"text"', 'null', '{"id":"a"}']) {
    first.storage.kept.clear();
    first.storage.kept.set(key, nonsense);
    const next = await open(snapshot(), first.storage);
    assert.equal(next.source.sends.length, 0, nonsense);
    next.store.toggleTick('r-beef');
    assert.equal(next.source.sends.length, 1, nonsense);
    assert.ok([...first.storage.kept.values()].some((v) => v.includes(next.source.sends[0].command.id)), nonsense);
  }
});

test('with storage full or blocked a change is still sent, and leaving warns', async () => {
  const no = () => { throw new Error('QuotaExceededError'); };
  for (const storage of [{ ...fakeStorage(), setItem: no }, { get length() { return no(); }, key: no, getItem: no, setItem: no, removeItem: no }]) {
    const page = await open(snapshot(), storage);
    page.store.toggleTick('r-beef');
    assert.equal(page.source.sends.length, 1);
    assert.equal(leaving(page.window), true);
    page.source.sends[0].resolve(snapshot(43));
    await settle();
    assert.equal(leaving(page.window), false);
  }
});

test('two open tabs keep each other\'s unsent changes, even when they write at once', async () => {
  const storage = fakeStorage();
  const one = await open(snapshot(), storage);
  const two = await open(snapshot(), storage);
  const { setItem } = storage;
  // The other tab writes between whatever this one has read and what it writes.
  storage.setItem = (k, v) => {
    storage.setItem = setItem;
    two.store.setTaste('d-plov', 'love');
    setItem(k, v);
  };
  one.store.toggleTick('r-beef');
  assert.deepEqual(kept(storage).map((c) => c.type).sort(), ['shop.tick', 'taste.set']);
  two.source.sends[0].resolve(snapshot(43));
  await settle();
  assert.deepEqual(kept(storage).map((c) => c.type), ['shop.tick']);
});

test('a retry with nothing waiting does not stop later changes being sent', async () => {
  const { store, source } = await open();
  await store.retry().done;
  store.toggleTick('r-beef');
  assert.equal(source.sends.length, 1);
});

test('what is waiting goes by itself when the connection returns', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const { store, source, st } = await open();
  source.online(false);
  store.toggleTick('r-beef');
  store.toggleTick('r-beef');
  source.sends[0].reject(unreachable());
  await settle();
  assert.equal(source.sends.length, 1);
  source.online(true);
  assert.equal(source.sends[1].command.id, source.sends[0].command.id);
  source.sends[1].resolve(snapshot(43));
  await settle();
  source.sends[2].resolve(snapshot(44));
  await settle();
  assert.deepEqual([source.sends[2].command.type, st.unsaved.length], ['shop.untick', 0]);
});

test('a server that keeps failing is asked again ever more slowly', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const { store, source } = await open();
  store.toggleTick('r-beef');
  for (const [i, wait] of [1000, 2000, 4000, 8000, 16000, 32000, 60000, 60000].entries()) {
    source.sends.at(-1).reject(unreachable());
    await settle();
    t.mock.timers.tick(wait - 1);
    assert.equal(source.sends.length, i + 1, `no sooner than ${wait} ms`);
    t.mock.timers.tick(1);
    assert.equal(source.sends.length, i + 2, `again after ${wait} ms`);
  }
  source.sends.at(-1).resolve(snapshot(43));
  await settle();
  store.setTaste('d-plov', 'love');
  source.sends.at(-1).reject(unreachable());
  await settle();
  const sent = source.sends.length;
  t.mock.timers.tick(1000);
  assert.equal(source.sends.length, sent + 1, 'a success starts the delay over');
});

// The server's answer to an added item: the row under its real key.
const withMilk = (revision) => snapshot(revision, (s) => {
  s.shop.push({ row: 'volume::oat milk', name: 'Oat milk', amount: '1', unit: 'l', buy: '1 l', list: 'market', ticked: false, added: true, needs: [] });
});
const addMilk = (store) => store.send('shop.add', { name: 'Oat  milk', amount: '1 l', list: 'market' });

test('a tick on a row just added waits for the add and names the real row', async () => {
  const { store, source, st } = await open();
  addMilk(store);
  store.toggleTick('new:Oat  milk');
  assert.equal(source.sends.length, 1);
  source.sends[0].resolve(withMilk(43));
  await settle();
  assert.deepEqual(source.sends[1].command.args, { row: 'volume::oat milk', amount: '1 l' });
  assert.equal(row(st, 'volume::oat milk').ticked, true);
  assert.equal(store.isUnsaved('tick:volume::oat milk'), false);
});

test('a tick pressed on the made-up row after the add is answered still finds the real one', async () => {
  const { store, source, st } = await open();
  addMilk(store);
  store.hold();
  source.sends[0].resolve(withMilk(43));
  await settle();
  store.toggleTick('new:Oat  milk');
  assert.equal(source.sends[1].command.args.row, 'volume::oat milk');
  assert.equal(row(st, 'volume::oat milk').ticked, true);
  store.release();
});

test('a tick held for an add is kept with the real row once the add is answered', async () => {
  const first = await open();
  addMilk(first.store);
  first.store.toggleTick('new:Oat  milk');
  first.source.sends[0].resolve(withMilk(43));
  await settle();
  assert.deepEqual(kept(first.storage).map((c) => c.args.row), ['volume::oat milk']);
});

test('a refused add takes the ticks on its row with it', async () => {
  const { store, source, storage } = await open();
  addMilk(store);
  store.toggleTick('new:Oat  milk');
  source.sends[0].reject(failure('refused', { code: 'invalid', snapshot: snapshot(42) }));
  await settle();
  assert.equal(source.sends.length, 1);
  assert.deepEqual(kept(storage), []);
});

test('a dish typed in by hand is never new to you', async () => {
  const { store } = await open();
  store.send('dish.create', { id: 'd-typed', name: 'Typed in by hand' });
  assert.equal(store.dishOf('d-typed').newToYou, false);
});

test('a command that cannot be replayed is still sent and says whether it was saved', async () => {
  const { store, source } = await open();
  const result = store.send('me.settings', { appearance: 'dark' }, { patch: () => { throw new Error('cannot replay'); } });
  assert.equal(source.sends.length, 1);
  source.sends[0].resolve(snapshot(43));
  assert.equal(await result.saved, true);
});

test('a kept command that cannot be replayed goes to the server to be refused', async () => {
  const first = await open();
  first.store.toggleTick('r-beef');
  const [key] = first.storage.kept.keys();
  first.storage.kept.set(key, JSON.stringify({ id: 'b', type: 'shop.add', args: {}, at: Date.now() }));
  const next = await open(snapshot(), first.storage);
  assert.equal(next.source.sends.length, 1);
  next.source.sends[0].reject(failure('refused', { code: 'invalid', snapshot: snapshot(42) }));
  await settle();
  assert.deepEqual(kept(first.storage), []);
});

test('a shopping or kitchen change is given up after a day, and any other is still sent', async (t) => {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: Date.UTC(2030, 2, 13, 12) });
  const first = await open();
  first.store.toggleTick('r-beef');
  const counted = first.st.snapshot.kitchen.find((i) => i.kind === 'count');
  first.store.send('kitchen.step', { id: counted.id, was: counted.amount, now: counted.amount + 1 });
  first.store.setTaste('d-plov', 'love');
  first.source.sends[0].reject(unreachable());
  await settle();

  t.mock.timers.setTime(Date.UTC(2030, 2, 14, 12));
  const atADay = await open(snapshot(), first.storage);
  assert.equal(atADay.source.sends[0].command.type, 'shop.tick', 'a day old is not yet too old');

  t.mock.timers.setTime(Date.UTC(2030, 2, 14, 12, 0, 1));
  const next = await open(snapshot(), first.storage);
  assert.deepEqual(next.source.sends.map((s) => s.command.type), ['taste.set']);
  // A code of its own: the screens word 'too-late', the server's refusal of an untick, for that alone.
  assert.deepEqual(next.notices.map((n) => n.code), ['given-up', 'given-up']);
});

test('word that the server is still gone does not hurry the next load', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const { source } = await open();
  source.online(false);
  t.mock.timers.tick(1000);
  assert.equal(source.loads.length, 2, 'one load still tells a lost connection from a sign-in that ran out');
  source.loads[1].reject(unreachable());
  await settle();
  source.online(false);
  source.online(false);
  assert.equal(source.loads.length, 2);
  t.mock.timers.tick(2000);
  assert.equal(source.loads.length, 3);
  source.loads[2].reject(unreachable());
  await settle();
  source.online(true);
  assert.equal(source.loads.length, 4, 'back again, it loads at once');
});

test('a change made before the first load goes after the ones kept from before', async () => {
  const first = await open();
  first.store.send('me.settings', { appearance: 'light' });
  first.source.sends[0].reject(unreachable());
  await settle();

  const next = await open(null, first.storage);
  next.source.loads[0].reject(unreachable());
  await settle();
  next.store.send('me.settings', { appearance: 'dark' });
  await next.store.retry().done;
  assert.equal(next.source.sends.length, 0, 'nothing goes before the person is known');

  next.store.reload();
  next.source.loads[1].resolve(snapshot());
  await settle();
  assert.equal(next.source.sends[0].command.args.appearance, 'light');
  next.source.sends[0].resolve(snapshot(43));
  await settle();
  assert.equal(next.source.sends[1].command.args.appearance, 'dark');
  assert.equal(next.st.snapshot.me.settings.appearance, 'dark');
});

const serverError = () => failure('failed');
// The command on its way fails with `error`, and every load still waiting is answered by `load`.
async function fail(source, error, load) {
  source.sends.at(-1).reject(error());
  await settle();
  for (let i = 0; i < source.loads.length; i++) {
    load(source.loads[i]);
    await settle();
  }
}

test('a command the server always fails on is given up, and the next one goes', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const { store, source, st, notices } = await open();
  const first = store.toggleTick('r-beef');
  store.setTaste('d-plov', 'love');
  for (let n = 1; n <= 5; n++) {
    assert.equal(source.sends.at(-1).command.type, 'shop.tick', `attempt ${n}`);
    await fail(source, serverError, (load) => load.resolve(snapshot()));
    if (n < 5) t.mock.timers.tick(60000);
  }
  assert.equal(await first.saved, false);
  assert.deepEqual(notices.map((n) => [n.kind, n.code]), [['refused', 'given-up']]);
  assert.equal(source.sends.at(-1).command.type, 'taste.set');
  assert.equal(row(st, 'r-beef').ticked, false);
});

test('a command is not given up while the server cannot be reached', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const { store, source, notices } = await open();
  store.toggleTick('r-beef');
  // No connection at all, and then errors from whatever stands in front of a server that is down.
  for (const error of [unreachable, serverError]) {
    for (let n = 0; n < 8; n++) {
      const sent = source.sends.length;
      await fail(source, error, (load) => load.reject(unreachable()));
      t.mock.timers.tick(60000);
      assert.equal(source.sends.length, sent + 1);
    }
  }
  assert.deepEqual(notices, []);
  assert.equal(source.sends.at(-1).command.type, 'shop.tick');
});

// The same household, seen by another of its members.
const robins = (revision) => snapshot(revision, (s) => {
  s.me = { ...s.me, id: 'p-robin', name: 'Robin', email: 'robin@example.com', body: null, overrides: { kcal: null, protein: null, fibre: null } };
});
const otherPerson = (revision) => failure('refused', { code: 'other_person', snapshot: robins(revision) });
const comeBack = (page) => page.document.dispatchEvent(new Event('visibilitychange'));

test('a command says whose it is, and so does a picture', async () => {
  const { store, source } = await open();
  const uploads = [];
  source.upload = async (file, person) => { uploads.push(person); return snapshot(43); };
  store.toggleTick('r-beef');
  await store.uploadPicture({});
  assert.equal(source.sends[0].command.for, example.me.id);
  assert.deepEqual(uploads, [example.me.id]);
});

test('no picture is sent before the person is known', async () => {
  const { store, source } = await open(null);
  let sent = 0;
  source.upload = async () => { sent++; return snapshot(); };
  assert.deepEqual([(await store.uploadPicture({})).ok, sent], [false, 0]);
});

for (const [which, revision] of [['the same', example.revision], ['a newer', example.revision + 1]]) {
  test(`an open page whose person changes, at ${which} revision, keeps nothing of the earlier one`, async () => {
    const robin = await open(robins(revision));
    robin.store.setTaste('d-bread', 'never');
    const page = await open(snapshot(), robin.storage);
    const { store, source, st, storage, notices } = page;
    let reloads = 0;
    location.reload = () => { reloads++; };
    store.send('kitchen.remove', { id: 'k-rice' });
    source.sends[0].reject(unreachable());
    await settle();
    const tick = store.toggleTick('r-beef');
    store.send('me.targets', { kcal: 1500, protein: null, fibre: null });
    assert.equal(st.snapshot.me.overrides.kcal, 1500);

    comeBack(page);
    source.loads.at(-1).resolve(robins(revision));
    await settle();
    source.sends.at(-1).reject(otherPerson(revision));
    await settle();

    assert.equal(st.snapshot.me.id, 'p-robin');
    assert.equal(st.snapshot.me.body, null);
    assert.equal(st.snapshot.me.overrides.kcal, null);
    assert.equal(row(st, 'r-beef').ticked, false);
    assert.deepEqual([st.unsaved, notices], [[], []]);
    assert.equal(await tick.saved, false);
    assert.equal(leaving(page.window), false);
    assert.equal(reloads, 1, 'the screens hold drafts of their own');
    assert.equal(source.sends.length, 2, 'the fresh page does the sending');
    assert.deepEqual(kept(storage).map((c) => c.type).sort(), ['kitchen.remove', 'shop.tick', 'taste.set'], 'targets are never stored');

    const back = await open(snapshot(), storage);
    assert.deepEqual([back.source.sends[0].command.type, back.source.sends[0].command.for], ['kitchen.remove', example.me.id]);
  });
}

test('a command refused as another person\'s is left for its owner, even while a press holds snapshots', async () => {
  const storage = fakeStorage();
  const theirs = await open(robins(42), storage);
  theirs.store.setTaste('d-plov', 'love');
  const mine = await open(snapshot(), storage);
  mine.store.toggleTick('r-beef');
  mine.source.sends[0].reject(unreachable());
  await settle();
  mine.store.hold();
  const { done } = mine.store.retry();
  mine.source.sends[1].reject(otherPerson(42));
  assert.equal((await done).ok, false);
  assert.equal(mine.st.snapshot.me.id, 'p-robin');
  assert.deepEqual(mine.source.sends.map((s) => [s.command.type, s.command.for]), [['shop.tick', example.me.id], ['shop.tick', example.me.id], ['taste.set', 'p-robin']]);
  assert.deepEqual(kept(storage).map((c) => c.type).sort(), ['shop.tick', 'taste.set']);
  assert.deepEqual(mine.notices, []);
  mine.store.release();
});

test('a late answer for the earlier person does not bring them back', async () => {
  const page = await open();
  const { store, source, st } = page;
  store.toggleTick('r-beef');
  comeBack(page);
  source.loads.at(-1).resolve(robins(42));
  await settle();
  source.sends[0].resolve(snapshot(43));
  await settle();
  assert.equal(st.snapshot.me.id, 'p-robin');
  assert.deepEqual(kept(page.storage), [], 'it was saved, so it is not sent again');
});

test('a load asked before the person changed is not taken for theirs', async () => {
  const page = await open();
  const { store, source, st } = page;
  comeBack(page);
  const late = source.loads.at(-1);
  source.upload = async () => { throw otherPerson(42); };
  await store.uploadPicture({});
  assert.equal(st.snapshot.me.id, 'p-robin');
  late.resolve(snapshot(44));
  await settle();
  assert.equal(st.snapshot.me.id, 'p-robin');
  assert.equal(source.loads.length, 3, 'asked again, since that answer says nothing now');
});

test('a screen that cannot act now is told why, a sign-in that ran out before a lost connection', async () => {
  const { store, source, notices } = await open();
  assert.equal(store.blocked(), false);
  assert.deepEqual(notices, []);
  source.online(false);
  assert.equal(store.blocked(), true);
  assert.match(notices.at(-1).message, /connection/);
  store.toggleTick('r-beef');
  source.sends[0].reject(failure('expired'));
  await settle();
  assert.equal(store.blocked(), true);
  assert.equal(notices.at(-1).kind, 'expired');
  assert.match(notices.at(-1).message, /sign in/);
});

test('a page that has asked for a reload sends nothing as the new person', async () => {
  const page = await open();
  const { store, source, notices } = page;
  location.reload = () => {};
  const uploads = [];
  source.upload = async (file, person) => { uploads.push(person); return snapshot(43); };
  const waiting = store.send('me.profile', { name: 'Alex' });
  // A picture picked before the change is ready to send only after it.
  const shrunk = Promise.withResolvers();
  const picture = shrunk.promise.then(() => store.uploadPicture({}));
  comeBack(page);
  source.loads.at(-1).resolve(robins(42));
  await settle();
  assert.equal(await waiting.saved, false);
  assert.equal(store.send('me.profile', { name: 'Alex A' }).blocked, true);
  assert.equal(store.toggleTick('r-beef').blocked, true);
  assert.equal((await store.retry().done).ok, false);
  shrunk.resolve();
  assert.equal((await picture).ok, false);
  assert.equal(store.blocked(), true);
  source.sends[0].resolve(snapshot(43));
  await settle();
  assert.deepEqual([uploads, source.sends.length, notices], [[], 1, []]);
});

test('a screen that cannot draw the new person does not stop the reload', async () => {
  const page = await open();
  let reloads = 0;
  location.reload = () => { reloads++; };
  page.store.subscribe(() => { throw new Error('cannot draw'); });
  comeBack(page);
  page.source.loads.at(-1).resolve(robins(42));
  await settle();
  assert.equal(reloads, 1);
});

test('a server that fails on everything costs one change, until another has been saved', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const { store, source, notices } = await open();
  store.toggleTick('r-beef');
  store.setTaste('d-plov', 'love');
  const failOften = async (times) => {
    for (let n = 0; n < times; n++) {
      await fail(source, serverError, (load) => load.resolve(snapshot()));
      t.mock.timers.tick(60000);
    }
  };
  await failOften(20);
  assert.equal(notices.length, 1);
  assert.equal(source.sends.at(-1).command.type, 'taste.set');

  source.sends.at(-1).resolve(snapshot(43));
  await settle();
  store.toggleTick('r-coffee');
  await failOften(5);
  assert.equal(notices.length, 2, 'after a success the server is trusted again');
});

test('what an edit was made against stays out of the page\'s data', async () => {
  const { store, st } = await open();
  const { id } = st.snapshot.dishes[0];
  const item = st.snapshot.kitchen.find((i) => i.kind === 'count');
  const supplement = st.snapshot.supplements[0];
  store.send('dish.update', { id, name: 'Soup', was: { name: 'Stew' } });
  store.send('supplement.update', { id: supplement.id, name: 'Zinc', was: { name: supplement.name } });
  store.send('kitchen.update', { id: item.id, amount: 9, was: item.amount, wasUnit: item.unit });
  for (const list of ['dishes', 'supplements', 'kitchen']) {
    assert.equal(st.snapshot[list].some((x) => 'was' in x || 'wasUnit' in x), false, list);
  }
  assert.equal(st.snapshot.dishes[0].name, 'Soup');
});

test('a removed or unticked row stays only while something still holds it on the list', async () => {
  const bought = (key, change) => ({ row: key, name: key, amount: '1', unit: '', buy: '1', list: 'market', ticked: true, added: true, needs: [], ...change });
  const need = { date: '2030-03-14', dishId: 'd-plov', dishName: 'Plov' };
  const { store, st } = await open(snapshot(42, (s) => {
    s.shop = [bought('removed-bought'), bought('removed-wanted', { ticked: false }), bought('unticked-leftover', { added: false }),
      bought('unticked-planned', { added: false, needs: [need] })];
  }));
  store.send('shop.remove', { row: 'removed-bought' });
  store.send('shop.remove', { row: 'removed-wanted' });
  store.send('shop.untick', { row: 'unticked-leftover' });
  store.send('shop.untick', { row: 'unticked-planned' });
  assert.deepEqual(st.snapshot.shop.map((r) => [r.row, r.ticked, r.added]),
    [['removed-bought', true, false], ['unticked-planned', false, false]]);
});

// Only the server can say what a number becomes in another unit.
test('a unit changed alone shows with the server\'s number, and one typed with its number shows at once', async () => {
  const { store, st } = await open();
  const [first, second] = st.snapshot.kitchen.filter((i) => i.kind === 'count');
  const held = (id) => { const i = st.snapshot.kitchen.find((x) => x.id === id); return [i.amount, i.unit]; };
  store.send('kitchen.update', { id: first.id, unit: 'g' });
  store.send('kitchen.update', { id: second.id, unit: 'g', amount: 500, was: second.amount, wasUnit: second.unit });
  assert.deepEqual(held(first.id), [first.amount, first.unit]);
  assert.deepEqual(held(second.id), [500, 'g']);
});

test('anybody\'s kept changes are removed from the browser once they are too old to send', async (t) => {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: Date.UTC(2030, 0, 1) });
  const storage = fakeStorage();
  const leaveUnsent = async (first, name) => {
    const page = await open(first, storage);
    page.store.send('me.profile', { name });
    page.source.sends[0].reject(unreachable());
    await settle();
  };
  await leaveUnsent(robins(42), 'Robin B');
  t.mock.timers.setTime(Date.UTC(2030, 0, 3));
  await leaveUnsent(snapshot(42, (s) => { s.me = { ...s.me, id: 'p-sam' }; }), 'Sam B');
  storage.setItem('nutrition.other', 'untouched');
  t.mock.timers.setTime(Date.UTC(2030, 0, 31));
  await open(snapshot(), storage);
  assert.equal(storage.getItem('nutrition.other'), 'untouched');
  storage.removeItem('nutrition.other');
  assert.deepEqual(kept(storage).map((c) => c.args.name), ['Sam B']);
});

test('a picture saved after the person changed does not bring the earlier one back', async () => {
  const page = await open();
  const { store, source, st } = page;
  const answer = Promise.withResolvers();
  source.upload = () => answer.promise;
  const upload = store.uploadPicture({});
  comeBack(page);
  source.loads.at(-1).resolve(robins(42));
  await settle();
  answer.resolve(snapshot(43));
  await upload;
  assert.equal(st.snapshot.me.id, 'p-robin');
});

test('a retry counts what it gave up and what was refused apart from what it saved', async (t) => {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: Date.UTC(2030, 2, 13, 12) });
  const { store, source, notices } = await open();
  store.toggleTick('r-beef');
  source.sends[0].reject(unreachable());
  await settle();
  t.mock.timers.setTime(Date.UTC(2030, 2, 14, 11));
  store.setTaste('d-plov', 'love');
  store.setTaste('d-bread', 'never');
  t.mock.timers.setTime(Date.UTC(2030, 2, 14, 13));
  const { done } = store.retry();
  source.sends[1].reject(failure('refused', { code: 'invalid', snapshot: snapshot(42) }));
  await settle();
  source.sends[2].resolve(snapshot(43));
  assert.deepEqual(await done, { ok: false, saved: 1, refused: 2, pending: 0 });
  assert.deepEqual(notices.map((n) => n.code), ['given-up', 'invalid']);
});

test('news of a send that failed or a lost connection waits for a press to end', async () => {
  const { store, source, emitted } = await open();
  store.toggleTick('r-beef');
  emitted.count = 0;
  press('pointerdown');
  source.sends[0].reject(unreachable());
  source.online(false);
  await settle();
  assert.equal(emitted.count, 0, 'a line that appears now would move what is under the finger');
  assert.equal(store.isUnsaved('tick:r-beef'), true);
  press('pointercancel');
  assert.equal(emitted.count, 1);
});

test('news of a refused send waits for a press to end', async () => {
  const { store, source, emitted } = await open();
  store.toggleTick('r-beef');
  emitted.count = 0;
  press('pointerdown');
  source.sends[0].reject(failure('refused', { code: 'changed', snapshot: snapshot(42) }));
  await settle();
  assert.equal(emitted.count, 0);
  press('pointercancel');
  assert.equal(emitted.count, 1);
});

test('news of a command given up waits for a press to end', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const { store, source, emitted } = await open();
  store.toggleTick('r-beef');
  for (let n = 1; n < 5; n++) {
    await fail(source, serverError, (load) => load.resolve(snapshot()));
    t.mock.timers.tick(60000);
  }
  emitted.count = 0;
  press('pointerdown');
  await fail(source, serverError, (load) => load.resolve(snapshot()));
  assert.equal(store.isUnsaved('tick:r-beef'), false, 'it was given up');
  assert.equal(emitted.count, 0);
  press('pointercancel');
  assert.equal(emitted.count, 1);
});

test('a change to a row whose add was refused counts as refused after a retry, not as waiting', async () => {
  const { store, source } = await open();
  store.send('shop.add', { name: 'Leeks', amount: '2', list: 'market' });
  source.sends[0].reject(unreachable());
  await settle();
  store.toggleTick('new:Leeks');
  const { done } = store.retry();
  source.sends[1].reject(failure('refused', { code: 'invalid', snapshot: snapshot(42) }));
  assert.deepEqual(await done, { ok: false, saved: 0, refused: 2, pending: 0 });
});

// The development preview stands in for the server, so it has to turn down what the server turns down.
async function preview(flag = 'ready') {
  const source = previewSource(flag);
  const first = await source.load();
  let n = 0;
  const send = (type, args, more) => source.send({ id: `c${++n}`, type, for: first.me.id, args, ...more });
  return { source, first, send };
}
const refusal = (code) => (err) => err.kind === 'refused' && err.code === code && !!err.snapshot;

test('the preview turns down a change or a picture made for somebody else', async () => {
  const { source, first, send } = await preview();
  await assert.rejects(send('me.settings', { appearance: 'dark' }, { for: 'sam' }), refusal('other_person'));
  await assert.rejects(source.upload(new Blob(['x']), 'sam'), refusal('other_person'));
  assert.deepEqual((await source.load()).me, first.me);
});

test('the preview applies a command sent twice only once', async () => {
  const { first, send } = await preview();
  const item = first.kitchen.find((i) => i.kind === 'count');
  const step = () => send('kitchen.step', { id: item.id, was: item.amount, now: item.amount + 1 }, { id: 'again' });
  await step();
  assert.equal((await step()).kitchen.find((i) => i.id === item.id).amount, item.amount + 1);
});

test('the preview adds a counted step to what the kitchen holds by now', async () => {
  const { first, send } = await preview();
  const item = first.kitchen.find((i) => i.kind === 'count');
  await send('kitchen.update', { id: item.id, amount: 7, was: item.amount, wasUnit: item.unit });
  const after = await send('kitchen.step', { id: item.id, was: item.amount, now: item.amount + 1, unit: item.unit });
  assert.equal(after.kitchen.find((i) => i.id === item.id).amount, 8);
  await assert.rejects(send('kitchen.step', { id: item.id, was: 8, now: 9, unit: 'sacks' }), refusal('changed'));
});

test('the preview refuses an edit made against what is no longer saved', async () => {
  const { first, send } = await preview();
  const [dish] = first.dishes;
  const [supplement] = first.supplements;
  const counted = first.kitchen.find((i) => i.kind === 'count');
  const { date, meals: [meal] } = first.days.find((d) => d.meals.length);
  const stale = [
    ['dish.update', { id: dish.id, name: 'Soup', was: { name: 'Stew' } }],
    ['supplement.update', { id: supplement.id, name: 'Zinc', was: { name: 'Iron' } }],
    ['kitchen.update', { id: counted.id, amount: 9, was: counted.amount + 1, wasUnit: counted.unit }],
    ['kitchen.update', { id: counted.id, amount: 9, was: counted.amount, wasUnit: 'sacks' }],
    ['meal.put', { date, slot: meal.slot, dish: null, was: 'd-other' }],
  ];
  for (const [type, args] of stale) await assert.rejects(send(type, args), refusal('changed'), type);
  await assert.rejects(send('dish.update', { id: dish.id, name: 'Soup', was: { oneLine: 'x' } }), refusal('invalid'));
  await assert.rejects(send('kitchen.update', { id: counted.id, amount: 9, was: counted.amount }), refusal('invalid'));
  const renamed = await send('kitchen.update', { id: counted.id, unit: 'sacks' });
  assert.equal(renamed.kitchen.find((i) => i.id === counted.id).unit, 'sacks');
});

test('the preview takes an edit that changes one field, and takers in any order', async () => {
  const { first, send } = await preview();
  const supplement = first.supplements.find((s) => s.takers.length > 1);
  const after = await send('supplement.update', { id: supplement.id, perDay: 2, takers: supplement.takers, was: { perDay: 1, takers: [...supplement.takers].reverse() } });
  assert.deepEqual(after.supplements.find((s) => s.id === supplement.id), { ...supplement, perDay: 2 });
});

test('the preview of a first run has no dishes and plans none', async () => {
  const { first, send } = await preview('empty');
  assert.deepEqual(first.dishes, []);
  await assert.rejects(send('plan.fill', { dates: [first.today] }), refusal('no-dishes'));
});

test('the preview works out how an item kept by level stands, and says enough only when the list asks for none', async () => {
  const { first, send } = await preview();
  assert.deepEqual(first.kitchen.filter((i) => !i.standing), []);
  const set = async (id, level) => (await send('kitchen.update', { id, level })).kitchen.find((i) => i.id === id).standing;
  assert.equal(await set('k-oats', 'almost-none'), 'buy-more');
  assert.equal(await set('k-oats', 'plenty'), 'enough');
  assert.equal(await set('k-rice', 'plenty'), 'might-run-short', 'the list still asks for rice');
  const rice = first.shop.find((r) => r.name === 'Long-grain rice');
  const after = await send('shop.tick', { row: rice.row, amount: `${rice.amount} ${rice.unit}` });
  assert.equal(after.kitchen.find((i) => i.id === 'k-rice').standing, 'enough');
});

test('the preview can show one estimated dish and a person with no targets', async () => {
  const { first } = await preview('nogoals');
  assert.equal(first.dishes.filter((d) => d.estimated).length, 1);
  assert.deepEqual([first.me.body, first.people[0].targets], [null, { kcal: null, protein: null, fibre: null }]);
});

test('a change that was not saved stays marked while it is sent again, until the server answers', async () => {
  const { store, source } = await open();
  store.toggleTick('r-beef');
  source.sends[0].reject(failure('unreachable'));
  await settle();
  store.retry();
  assert.equal(store.isUnsaved('tick:r-beef'), true, 'sent again, not yet answered');
  source.sends[1].reject(failure('unreachable'));
  await settle();
  store.retry();
  source.sends[2].resolve(snapshot(43));
  await settle();
  assert.equal(store.isUnsaved('tick:r-beef'), false, 'confirmed');

  store.setTaste('d-plov', 'love');
  source.sends[3].reject(failure('unreachable'));
  await settle();
  store.retry();
  source.sends[4].reject(failure('refused', { code: 'changed', snapshot: snapshot(44) }));
  await settle();
  assert.equal(store.isUnsaved('taste:d-plov'), false, 'refused');
});

test('a change made during a second send is marked only where it changes what is not saved', async () => {
  const { store, source } = await open();
  store.toggleTick('r-beef');
  source.sends[0].reject(failure('unreachable'));
  await settle();
  store.retry();
  assert.equal(store.toggleTick('r-beef').ok, true);
  assert.equal(store.setTaste('d-plov', 'love').ok, true);
  source.sends[1].resolve(snapshot(43));
  await settle();
  assert.equal(store.isUnsaved('tick:r-beef'), true, 'the row has a newer change still on its way');
  assert.equal(store.isUnsaved('taste:d-plov'), false, 'a first send');
});

// A Wednesday with two days before it and one after, each with breakfast and the evening's main meal.
const DAY = { mon: '2030-03-11', tue: '2030-03-12', wed: '2030-03-13', thu: '2030-03-14' };
const dish = (id, kcal, vitaminC) => ({ id, name: `Dish ${id}`, kcal, protein: kcal / 10, fibre: 4, fat: 10, carb: 40, vitamins: { vitaminC }, removed: false });
const household = (change, revision) => snapshot(revision, (s) => {
  Object.assign(s, { today: DAY.wed, daysFrom: '2030-02-27', daysTo: '2030-03-27', supplements: [], eaten: [] });
  s.days = Object.values(DAY).map((date) => ({ date, meals: [{ slot: 'breakfast', dish: 'porridge' }, { slot: 'main', dish: 'stew' }] }));
  s.dishes = [dish('porridge', 300, 9), dish('stew', 800, 18), dish('soup', 400, 45)];
  change?.(s);
});
const had = (date, slot, over) => ({
  id: `${date}:${slot}`, date, slot, mark: `mark-${date}-${slot}`, state: 'eaten', dish: 'porridge', name: 'Dish porridge', portion: 1,
  food: { kcal: 300, protein: 30, fibre: 4, fat: 10, carb: 40, vitamins: { vitaminC: 9 } },
  planned: { dish: 'porridge', name: 'Dish porridge', kcal: 300 }, ...over,
});
const sent = (source) => source.sends.map((c) => c.command);
const mealOf = (store, date, slot) => store.eatenDay(date).rows.find((r) => r.slot === slot);
// Answers the command on its way with a snapshot that holds nothing new.
async function confirm(source, next) {
  source.sends.at(-1).resolve(next);
  await settle();
}

test('a day counts what was recorded, what is left of the plan, and how far that is from it', async () => {
  const { store } = await open(household());
  store.recordMeal(DAY.wed, 'breakfast');
  let day = store.eatenDay(DAY.wed);
  assert.deepEqual([day.eaten.kcal, day.rest.kcal, day.difference, day.complete], [300, 800, 0, false]);
  store.recordMeal(DAY.wed, 'main', { dish: 'soup', portion: 0.5 });
  store.addExtra(DAY.wed, { name: 'Cake', size: 'medium' });
  day = store.eatenDay(DAY.wed);
  assert.deepEqual([day.eaten.kcal, day.rest.kcal, day.planned.kcal, day.difference, day.complete, day.rough], [1100, 0, 1100, 0, true, true]);
  store.recordMeal(DAY.wed, 'main', { skipped: true });
  day = store.eatenDay(DAY.wed);
  assert.deepEqual([day.eaten.kcal, day.difference, mealOf(store, DAY.wed, 'main').planned.name], [900, -200, 'Dish stew']);
});

const NO_KCAL = { kcal: null, vitamins: {} };
const PORRIDGE_UNKNOWN = { dish: 'porridge', name: 'Dish porridge', kcal: null };
for (const [what, records, difference] of [
  ['a dish with no figure for a planned one', [had(DAY.tue, 'main', { dish: 'soup', food: NO_KCAL })], null],
  ['a dish with a figure for one planned without', [had(DAY.tue, 'breakfast', { dish: 'soup', planned: PORRIDGE_UNKNOWN })], null],
  ['another portion of a dish with no figure', [had(DAY.tue, 'breakfast', { portion: 2, food: NO_KCAL, planned: PORRIDGE_UNKNOWN })], null],
  ['a skipped meal whose planned figure is unknown', [had(DAY.tue, 'breakfast', { state: 'skipped', food: null, planned: PORRIDGE_UNKNOWN })], null],
  ['an extra with no figure', [had(DAY.tue, 'x', { id: 'x1', slot: null, food: NO_KCAL, planned: null })], null],
  // Eaten as planned, so it is no difference, and the other meal's still shows.
  ['a dish with no figure eaten as planned', [had(DAY.tue, 'breakfast', { food: NO_KCAL, planned: PORRIDGE_UNKNOWN }), had(DAY.tue, 'main', { state: 'skipped', food: null })], -300],
]) {
  test(`the difference from the plan, with ${what}`, async () => {
    const { store } = await open(household((s) => { s.eaten = records; }));
    assert.equal(store.eatenDay(DAY.tue).difference, difference);
  });
}

test('an unmarked meal with no figure leaves the difference known', async () => {
  const { store } = await open(household((s) => { s.dishes[1].kcal = null; s.eaten = [had(DAY.tue, 'breakfast', { portion: 2 })]; }));
  assert.equal(store.eatenDay(DAY.tue).difference, 300);
});

test('a record keeps its food when the dish changes or its meal leaves the plan', async () => {
  const { store, source } = await open(household((s) => { s.eaten = [had(DAY.tue, 'breakfast'), had(DAY.tue, 'main', { dish: 'soup', name: 'Old soup' })]; }));
  await arrive(source, household((s) => {
    s.eaten = [had(DAY.tue, 'breakfast'), had(DAY.tue, 'main', { dish: 'soup', name: 'Old soup' })];
    s.dishes[0].kcal = 999;
    s.days[1].meals = [];
  }, 43));
  assert.deepEqual(store.eatenDay(DAY.tue).rows.map((r) => [r.name, r.figures.kcal]), [['Dish porridge', 300], ['Old soup', 300]]);
  store.recordMeal(DAY.tue, 'breakfast', { portion: 2 });
  store.recordMeal(DAY.tue, 'main', { dish: 'soup', portion: 0.5 });
  assert.deepEqual(store.eatenDay(DAY.tue).rows.map((r) => [r.name, r.figures.kcal]), [['Dish porridge', 600], ['Old soup', 150]]);
});

// A record of typed food whose planned dish has since left the plan and the household's dishes.
const BORSCHT = { dish: 'borscht', name: 'Borscht', kcal: 390 };
const toast = (over) => had(DAY.tue, 'main', { dish: null, name: 'Toast', food: { kcal: 600, vitamins: {} }, planned: BORSCHT, ...over });
const without = (meals, record) => household((s) => { s.days[1].meals = meals; s.eaten = [record]; });

for (const [how, meals] of [['replanned', [{ slot: 'main', dish: 'porridge' }]], ['cleared', []]]) {
  test(`a record keeps its planned dish once that is removed and its meal ${how}`, async () => {
    const { store } = await open(without(meals, toast()));
    store.recordMeal(DAY.tue, 'main', { name: 'Toast', size: 'large' });
    const { record } = mealOf(store, DAY.tue, 'main');
    assert.deepEqual([record.food.kcal, record.planned, store.eatenDay(DAY.tue).difference], [900, BORSCHT, 510]);
    store.recordMeal(DAY.tue, 'main', { skipped: true });
    assert.deepEqual(mealOf(store, DAY.tue, 'main').record.planned, BORSCHT);
  });

  for (const [from, over] of [['typed food', {}], ['skipped', { state: 'skipped', dish: 'borscht', name: 'Borscht', food: null }]]) {
    test(`"ate it" on a ${from} record records the removed planned dish, its meal ${how}`, async () => {
      const { store } = await open(without(meals, toast(over)));
      store.recordMeal(DAY.tue, 'main');
      const { record } = mealOf(store, DAY.tue, 'main');
      assert.deepEqual([record.state, record.dish, record.name, record.planned], ['eaten', 'borscht', 'Borscht', BORSCHT]);
      assert.deepEqual(record.food, { kcal: 390, protein: null, fibre: null, fat: null, carb: null, vitamins: {} });
    });
  }
}

test('a planned dish since removed is eaten with the figures the record kept, not its last ones', async () => {
  for (const what of [undefined, { dish: 'borscht' }]) {
    const { store } = await open(household((s) => {
      s.dishes.push({ ...dish('borscht', 520, 9), name: 'Beetroot soup', removed: true });
      s.eaten = [toast()];
    }));
    store.recordMeal(DAY.tue, 'main', what);
    const { record } = mealOf(store, DAY.tue, 'main');
    assert.deepEqual([record.name, record.food.kcal, record.planned], ['Borscht', 390, BORSCHT]);
  }
});

test('a tick made with no connection carries what was on the page, shows at once as unsaved and leaves the plan alone', async () => {
  const { store, source, st } = await open(household());
  const plan = JSON.stringify([st.snapshot.days, st.snapshot.dishes]);
  source.online(false);
  assert.equal(store.recordMeal(DAY.wed, 'breakfast').queued, true);
  const [args] = st.snapshot.eaten;
  assert.deepEqual([args.id, args.food.kcal, args.food.vitamins, args.planned], [`${DAY.wed}:breakfast`, 300, { vitaminC: 9 }, { dish: 'porridge', name: 'Dish porridge', kcal: 300 }]);
  assert.deepEqual([mealOf(store, DAY.wed, 'breakfast').marked, mealOf(store, DAY.wed, 'breakfast').unsaved], [true, true]);
  assert.equal(JSON.stringify([st.snapshot.days, st.snapshot.dishes]), plan);
});

test('a record is called unsaved once it has waited a second, and other changes only once they fail', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'] });
  const { store, emitted, source, st } = await open(household());
  store.setTaste('stew', 'love');
  store.recordMeal(DAY.wed, 'breakfast');
  const id = `${DAY.wed}:breakfast`;
  emitted.count = 0;
  t.mock.timers.tick(999);
  assert.deepEqual([store.isRecordUnsaved(id), emitted.count], [false, 0]);
  t.mock.timers.tick(1);
  assert.deepEqual([store.isRecordUnsaved(id), emitted.count, st.unsaved.map((u) => u.key)], [true, 1, [`eaten:${id}`]]);
  await confirm(source, household(undefined, 43));
  await confirm(source, household((s) => { s.eaten = [had(DAY.wed, 'breakfast')]; }, 44));
  assert.equal(store.isRecordUnsaved(id), false);
});

test('a record that could not be sent is unsaved at once', async () => {
  const { store, source } = await open(household());
  store.recordMeal(DAY.wed, 'breakfast');
  source.sends[0].reject(unreachable());
  await settle();
  assert.equal(store.isRecordUnsaved(`${DAY.wed}:breakfast`), true);
});

test('losing the connection makes a record on its way unsaved at once, and nothing else on its way', async () => {
  const { store, source, st } = await open(household());
  store.setTaste('stew', 'love');
  store.recordMeal(DAY.wed, 'breakfast');
  source.online(false);
  assert.deepEqual(st.unsaved.map((u) => u.key), [`eaten:${DAY.wed}:breakfast`]);
});

test('a refused record takes the later changes to it along, shows what the server holds and says so once', async () => {
  const { store, source, notices } = await open(household());
  const first = store.recordMeal(DAY.wed, 'breakfast');
  const later = store.recordMeal(DAY.wed, 'breakfast', { portion: 2 });
  store.recordMeal(DAY.wed, 'main');
  const theirs = had(DAY.wed, 'breakfast', { mark: 'elsewhere', state: 'skipped', food: null });
  source.sends[0].reject(failure('refused', { code: 'changed', snapshot: household((s) => { s.eaten = [theirs]; }, 43) }));
  await settle();
  assert.deepEqual([await first.saved, await later.saved, notices.length], [false, false, 1]);
  assert.deepEqual(mealOf(store, DAY.wed, 'breakfast').record, theirs);
  assert.deepEqual(sent(source).map((c) => c.args.id), [`${DAY.wed}:breakfast`, `${DAY.wed}:main`]);
});

test('undo puts back the old record with its own figures, or takes a new one away', async () => {
  const old = had(DAY.tue, 'breakfast', { food: { kcal: 123, vitamins: {} } });
  const { store, st } = await open(household((s) => { s.eaten = [old]; }));
  const cleared = store.clearMeal(DAY.tue, 'breakfast');
  assert.equal(mealOf(store, DAY.tue, 'breakfast').marked, false);
  cleared.undo();
  assert.deepEqual({ ...st.snapshot.eaten[0], mark: old.mark }, old);
  assert.notEqual(st.snapshot.eaten[0].mark, old.mark);
  store.recordMeal(DAY.wed, 'main').undo();
  assert.equal(mealOf(store, DAY.wed, 'main').marked, false);
});

test('an undo leaves a record alone once it has been changed again', async () => {
  const { store } = await open(household());
  const tick = store.recordMeal(DAY.wed, 'breakfast');
  store.recordMeal(DAY.wed, 'breakfast', { portion: 2 });
  assert.equal(tick.undo().ok, false);
  assert.equal(mealOf(store, DAY.wed, 'breakfast').record.portion, 2);
});

test('each change names the record it saw, so that changes made offline follow one another', async () => {
  const { store, source } = await open(household());
  store.recordMeal(DAY.wed, 'breakfast');
  store.clearMeal(DAY.wed, 'breakfast');
  await confirm(source, household(undefined, 43));
  const [put, remove] = sent(source);
  assert.deepEqual([put.args.was, remove.type, remove.args.was], [null, 'eaten.remove', put.args.mark]);
});

test('ticking all marks only the unmarked meals, and its undo takes only those back', async () => {
  const { store } = await open(household((s) => { s.eaten = [had(DAY.mon, 'breakfast', { portion: 0.5 })]; }));
  const all = store.tickAll(DAY.mon);
  assert.deepEqual([all.recordIds, store.eatenDay(DAY.mon).complete], [[`${DAY.mon}:main`], true]);
  all.undo();
  assert.deepEqual(store.eatenDay(DAY.mon).rows.map((r) => r.record?.portion ?? null), [0.5, null]);
});

test('nothing can be recorded on a day ahead or further back than fourteen days', async () => {
  const { store, source } = await open(household((s) => { s.days.push({ date: '2030-02-27', meals: [{ slot: 'main', dish: 'stew' }] }); }));
  for (const date of [DAY.thu, '2030-02-26']) assert.equal(store.addExtra(date, { name: 'Cake', size: 'small' }).ok, false);
  assert.equal(store.recordMeal(DAY.thu, 'main').ok, false);
  assert.equal(store.recordMeal('2030-02-27', 'main').ok, true);
  assert.equal(sent(source).length, 1);
});

test('an extra is shown once over a snapshot that already holds it', async () => {
  const { store, source } = await open(household());
  const { recordIds: [id] } = store.addExtra(DAY.wed, { name: '  Birthday \n cake ', size: 'small' });
  assert.equal(store.eatenDay(DAY.wed).extras[0].name, 'Birthday cake');
  await arrive(source, household((s) => { s.eaten = [sent(source)[0].args]; }, 43));
  assert.deepEqual(store.eatenDay(DAY.wed).extras.map((x) => x.id), [id]);
  store.removeExtra(id);
  assert.deepEqual(store.eatenDay(DAY.wed).extras, []);
});

test('the week\'s average takes only days with every meal marked, and vitamins only what was eaten', async () => {
  const { store } = await open(household((s) => {
    s.eaten = [had(DAY.mon, 'breakfast'), had(DAY.mon, 'main', { portion: 2 }), had(DAY.tue, 'breakfast')];
  }));
  const week = store.week().filter((d) => d.date >= DAY.mon);
  assert.deepEqual([store.weekAverage(week).kcal, store.weekAverage(week).days, store.weekAverage(week).of], [900, 1, 3]);
  const c = (date) => store.vitamins(date).find((v) => v.key === 'vitaminC').food;
  // 9 and twice 9 eaten on Monday, nothing yet today, the plan's 9 and 18 tomorrow.
  assert.deepEqual([c(DAY.mon), c(DAY.wed), c(DAY.thu)], [c(DAY.thu), 0, c(DAY.mon)]);
  assert.ok(c(DAY.mon) > 0);
});

test('a day with nothing planned is never complete, and what was had on top still counts', async () => {
  const { store } = await open(household((s) => { s.days[2].meals = []; }));
  store.addExtra(DAY.wed, { name: 'Cake', size: 'large' });
  const day = store.eatenDay(DAY.wed);
  assert.deepEqual([day.rows, day.eaten.kcal, day.total.proteinG, day.complete], [[], 900, null, false]);
});

test('a mark waits in the browser for its own person only, and is given up after fourteen days', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: Date.UTC(2030, 2, 13) });
  const storage = fakeStorage();
  const first = await open(household(), storage);
  first.source.online(false);
  first.store.recordMeal(DAY.wed, 'breakfast');
  const other = await open(household((s) => { s.me.id = 'somebody-else'; }), storage);
  assert.deepEqual([other.st.snapshot.eaten, sent(other.source)], [[], []]);
  t.mock.timers.setTime(Date.UTC(2030, 2, 26));
  const again = await open(household(), storage);
  assert.equal(sent(again.source).length, 1);
  t.mock.timers.setTime(Date.UTC(2030, 2, 28));
  const late = await open(household(), storage);
  assert.deepEqual([sent(late.source), late.notices.map((n) => n.code)], [[], ['given-up']]);
});

test('the preview\'s records reach a day part marked, one unmarked and one finished', async () => {
  const first = await previewSource('ready').load();
  const { store } = await open(first);
  const back = (n) => new Date(Date.parse(first.today) - n * 864e5).toISOString().slice(0, 10);
  const today = store.eatenDay(first.today);
  assert.deepEqual(today.rows.map((r) => [r.slot, r.marked, r.marked && r.dish !== r.planned.dish]),
    [['breakfast', true, false], ['other', true, true], ['main', false, false]]);
  assert.deepEqual([store.eatenDay(back(2)).rows.length, store.eatenDay(back(2)).unmarked], [3, 3]);
  const done = store.eatenDay(back(1));
  assert.deepEqual([done.complete, done.rows.some((r) => r.record.portion === 0.5), done.extras.length, done.rough], [true, true, 1, true]);
});

test('extras keep the order they were made in, with those not saved yet last', async () => {
  const extra = (id) => had(DAY.wed, null, { id, slot: null, planned: null });
  const { store, source } = await open(household((s) => { s.eaten = [extra('zz'), extra('aa')]; }));
  source.online(false);
  const made = [store.addExtra(DAY.wed, { dish: 'soup' }), store.addExtra(DAY.wed, { dish: 'soup' })].map((r) => r.recordIds[0]);
  const ids = store.eatenDay(DAY.wed).extras.map((x) => x.id);
  assert.deepEqual(ids, ['zz', 'aa', ...made]);
});

// The household's zone is five hours ahead of UTC, so that its midnight is not the device's. The
// person's own zone is another.
const zones = (household, mine) => (s) => { s.timeZone = household; s.me.timeZone = mine; };
const inAlmaty = zones('Asia/Almaty', 'America/Lima');
const almaty = (day, hour, minute = 0) => Date.UTC(2030, 2, day, hour - 5, minute);
const at = async (t, now, change) => {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now });
  return open(household(change));
};

test('past midnight in the household’s zone, what is marked today is marked on the new day', async (t) => {
  const { store, source } = await at(t, almaty(14, 0, 30), inAlmaty);
  source.online(false);
  assert.equal(store.today(), DAY.thu);
  store.recordMeal(store.today(), 'main');
  assert.deepEqual(store.eatenDay(DAY.thu).rows.map((r) => r.marked), [false, true]);
  assert.equal(store.eatenDay(DAY.wed).when, 'past');
});

test('a person whose own zone is already on tomorrow stays on the household’s day', async (t) => {
  const { store } = await at(t, Date.UTC(2030, 2, 13, 16), zones('Europe/Lisbon', 'Asia/Tokyo'));
  assert.equal(store.today(), DAY.wed);
});

test('a person whose own zone is still on yesterday moves on with the household', async (t) => {
  const { store } = await at(t, Date.UTC(2030, 2, 13, 16), zones('Asia/Tokyo', 'America/Lima'));
  assert.equal(store.today(), DAY.thu);
});

test('a household with no zone yet keeps the day of UTC', async (t) => {
  const { store } = await at(t, Date.UTC(2030, 2, 13, 23, 59), zones('', 'Asia/Tokyo'));
  assert.equal(store.today(), DAY.wed);
  t.mock.timers.tick(60000);
  assert.equal(store.today(), DAY.thu);
});

test('a household zone the browser does not know leaves the server’s day', async (t) => {
  const { store } = await at(t, Date.UTC(2030, 2, 20), zones('Nowhere/Atall', 'Asia/Tokyo'));
  assert.equal(store.today(), DAY.wed);
});

test('the next midnight follows the household’s clocks when they go forward', async (t) => {
  // Lisbon goes to summer time on 31 March, so that day ends at 23:00 UTC.
  const { store } = await at(t, Date.UTC(2030, 2, 31, 22, 59), (s) => {
    zones('Europe/Lisbon', 'America/Lima')(s);
    Object.assign(s, { today: '2030-03-31', daysFrom: '2030-03-17', daysTo: '2030-04-14' });
  });
  assert.equal(store.today(), '2030-03-31');
  t.mock.timers.tick(60000);
  assert.equal(store.today(), '2030-04-01');
});

test('a device clock that runs behind changes nothing', async (t) => {
  const { store } = await at(t, almaty(12, 12), inAlmaty);
  assert.equal(store.today(), DAY.wed);
});

test('a device clock weeks ahead stops at the last day held', async (t) => {
  const { store, st } = await at(t, almaty(60, 12), inAlmaty);
  assert.equal(store.today(), st.snapshot.daysTo);
  assert.notEqual(store.week(), null);
});

test('an open page is drawn again when midnight passes, and when it is looked at again', async (t) => {
  const { store, emitted } = await at(t, almaty(13, 23, 59), inAlmaty);
  t.mock.timers.tick(60000);
  assert.deepEqual([emitted.count, store.today()], [1, DAY.thu]);
  // A sleeping device runs no timers on time.
  t.mock.timers.setTime(almaty(15, 9));
  window.dispatchEvent(new Event('visibilitychange'));
  assert.equal(emitted.count, 2);
});

test('a record on a slot with nothing planned can be changed and skipped', async () => {
  const { store, source } = await open(household((s) => { s.eaten = [had(DAY.tue, 'other', { planned: null })]; }));
  assert.equal(store.recordMeal(DAY.tue, 'other', { portion: 2 }).ok, true);
  assert.deepEqual([mealOf(store, DAY.tue, 'other').figures.kcal, sent(source).at(-1).args.planned], [600, null]);
  await confirm(source, household(undefined, 43));
  await arrive(source, household((s) => { s.eaten = [had(DAY.tue, 'other', { planned: null })]; }, 44));
  assert.equal(store.recordMeal(DAY.tue, 'other', { skipped: true }).ok, true);
  const { state, dish: id, name, food, planned } = sent(source).at(-1).args;
  assert.deepEqual({ state, id, name, food, planned }, { state: 'skipped', id: null, name: '', food: null, planned: null });
});

test('a slot with neither a record nor a meal takes nothing', async () => {
  const { store } = await open(household());
  assert.equal(store.recordMeal(DAY.tue, 'other', { skipped: true }).ok, false);
});

test('another person’s unsent records are forgotten once they are too old to be taken', async (t) => {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: Date.UTC(2030, 2, 13, 12) });
  const storage = fakeStorage();
  const keep = (days, type) => {
    const slot = `nutrition.unsent.p-other.${String(Date.now() - days * 864e5).padStart(15, '0')}.000001.c${days}${type.slice(0, 3)}`;
    storage.kept.set(slot, JSON.stringify({ id: `c${days}`, type, args: {}, at: Date.now() - days * 864e5 }));
    return slot;
  };
  keep(15, 'eaten.put');
  const stays = [keep(13, 'eaten.remove'), keep(15, 'taste.set')];
  await open(snapshot(), storage);
  assert.deepEqual([...storage.kept.keys()].sort(), stays.sort());
});
