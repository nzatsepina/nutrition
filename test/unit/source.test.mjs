import { test } from 'node:test';
import assert from 'node:assert/strict';
import { apiSource } from '../../app/js/source.js';
import { previewSource } from '../../preview/source.js';

// The server's stream, spoken by hand.
function fakeStreams(t) {
  const streams = [];
  class Stream extends EventTarget {
    static CLOSED = 2;
    readyState = 1;
    constructor() { super(); streams.push(this); }
    close() { this.readyState = 2; }
    revision(data) { this.onmessage({ data }); }
    beat() { this.dispatchEvent(Object.assign(new Event('beat'), { data: '{}' })); }
  }
  const was = globalThis.EventSource;
  globalThis.EventSource = Stream;
  t.after(() => { globalThis.EventSource = was; });
  return streams;
}

test('an event passes on its revision and epoch', (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const streams = fakeStreams(t);
  const heard = [];
  const stop = apiSource().listen((...a) => heard.push(a), () => {});
  streams[0].revision('{"epoch":"e1","revision":43}');
  streams[0].revision('nonsense');
  assert.deepEqual(heard, [[43, 'e1']]);
  stop();
});

test('a stream silent for a minute is replaced and the page loads again', (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const streams = fakeStreams(t);
  const heard = [];
  const stop = apiSource().listen((...a) => heard.push(a), () => {});
  t.mock.timers.tick(59999);
  streams[0].beat();
  t.mock.timers.tick(59999);
  streams[0].revision('{"epoch":"e1","revision":43}');
  t.mock.timers.tick(59999);
  assert.equal(streams.length, 1);
  t.mock.timers.tick(1);
  assert.deepEqual([streams.length, streams[0].readyState, heard.at(-1)], [2, 2, []]);
  t.mock.timers.tick(60000);
  assert.equal(streams.length, 3, 'a new stream is watched too');
  stop();
  t.mock.timers.tick(600000);
  assert.deepEqual([streams.length, streams[2].readyState], [3, 2]);
});

test('the preview stays on its invented day, whatever day the device has', async (t) => {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: Date.UTC(2040, 0, 1) });
  const store = await import('../../app/js/store.js');
  await store.start(previewSource('ready'));
  assert.equal(store.today(), store.getState().snapshot.today);
});

test('the preview answers like the server, keeps nothing in the browser and asks for nothing', async (t) => {
  const was = globalThis.fetch;
  globalThis.fetch = () => assert.fail('a request was made');
  t.after(() => { globalThis.fetch = was; });
  const source = previewSource('ready');
  const first = await source.load();
  assert.equal(typeof first.epoch, 'string');
  assert.equal(source.keeps, false);
  const mine = first.me.id;
  const added = await source.send({ id: 'c1', type: 'shop.add', for: mine, args: { name: 'Oat milk', amount: '1 l', list: 'market' } });
  const row = added.shop.find((r) => r.name === 'Oat milk');
  assert.equal(row.row.startsWith('new:'), false);
  const ticked = await source.send({ id: 'c2', type: 'shop.tick', for: mine, args: { row: row.row, amount: '1 l' } });
  assert.equal(ticked.shop.find((r) => r.row === row.row).ticked, true);
  assert.equal(ticked.epoch, first.epoch);
  await assert.rejects(source.send({ id: 'c3', type: 'shop.untick', args: { row: row.row } }), { code: 'invalid' });
});

test('an error from the server is told apart from no connection', async (t) => {
  const was = globalThis.fetch;
  t.after(() => { globalThis.fetch = was; });
  globalThis.fetch = async () => new Response(null, { status: 500 });
  await assert.rejects(apiSource().send({}), { kind: 'failed' });
  globalThis.fetch = async () => { throw new TypeError('network'); };
  await assert.rejects(apiSource().send({}), { kind: 'unreachable' });
});

test('a picture is sent with the person it is for', async (t) => {
  const was = globalThis.fetch;
  t.after(() => { globalThis.fetch = was; });
  let headers;
  globalThis.fetch = async (path, init) => {
    ({ headers } = init);
    return new Response('{"snapshot":{}}', { headers: { 'Content-Type': 'application/json' } });
  };
  await apiSource().upload({ type: 'image/png' }, 'p-alex');
  assert.equal(headers['For-Person'], 'p-alex');
});

test('a sign-in that ran out is told apart from no connection', async (t) => {
  const was = globalThis.fetch;
  t.after(() => { globalThis.fetch = was; });
  const page = () => new Response('<!doctype html>', { headers: { 'Content-Type': 'text/html' } });
  for (const [answered, answer] of [
    // A browser that follows the move to the sign-in's own host is stopped there, as if unreached.
    ['a redirect', (init) => {
      if (init.redirect !== 'manual') throw new TypeError('blocked');
      return { type: 'opaqueredirect', status: 0, ok: false };
    }],
    ['a 401', () => new Response(null, { status: 401 })],
    ['a 403', () => new Response(null, { status: 403 })],
    ['a page where JSON belongs', page],
  ]) {
    globalThis.fetch = async (path, init) => answer(init);
    await assert.rejects(apiSource().load(), { kind: 'expired' }, answered);
  }
  globalThis.fetch = async () => { throw new TypeError('network'); };
  await assert.rejects(apiSource().load(), { kind: 'unreachable' });
});

test('the preview turns down a record against what it no longer holds, of another day or person', async () => {
  const source = previewSource('ready');
  const first = await source.load();
  const [held] = first.eaten;
  let n = 0;
  const send = (type, args, more) => source.send({ id: `e${++n}`, type, for: first.me.id, args, ...more });
  const change = { ...held, mark: 'new-mark', portion: 2 };
  await assert.rejects(send('eaten.put', { ...change, was: null }), { code: 'changed' });
  await assert.rejects(send('eaten.remove', { id: held.id, date: held.date, was: 'stale' }), { code: 'changed' });
  await assert.rejects(send('eaten.put', { ...change, id: 'x', slot: null, date: '2027-01-01', was: null }), { code: 'invalid' });
  await assert.rejects(send('eaten.put', { ...change, was: held.mark }, { for: 'sam' }), { code: 'other_person' });
  assert.deepEqual((await source.load()).eaten, first.eaten);
  // The same again, or a removal of what is gone, is no conflict.
  await send('eaten.put', { ...held, mark: 'other-mark', was: null });
  await send('eaten.remove', { id: 'gone', date: held.date, was: 'any' });
  const after = await send('eaten.remove', { id: held.id, date: held.date, was: 'other-mark' });
  assert.equal(after.eaten.length, first.eaten.length - 1);
});
