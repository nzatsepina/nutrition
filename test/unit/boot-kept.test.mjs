// Alone in its file, so that the screens are not yet fetched when the page starts, as after a reload.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { body } from './page.mjs';

const example = JSON.parse(readFileSync(new URL('../../internal/planner/testdata/snapshot.json', import.meta.url), 'utf8'));

test('a change kept from before a reload and refused at once is told with its reason', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const at = Date.now();
  const kept = new Map([[`nutrition.unsent.${example.me.id}.${String(at).padStart(15, '0')}.000000.c-1`, JSON.stringify({
    id: 'c-1', type: 'meal.put', args: { date: example.today, slot: 'main', dish: example.dishes[0].id, was: null }, label: 'Fish pie', at,
  })]]);
  globalThis.localStorage = {
    get length() { return kept.size; },
    key: (i) => [...kept.keys()][i] ?? null,
    getItem: (k) => kept.get(k) ?? null,
    setItem: (k, v) => kept.set(k, v),
    removeItem: (k) => kept.delete(k),
  };
  const { run } = await import('../../app/js/boot.js');
  await run({
    load: async () => structuredClone(example),
    send: async () => { throw Object.assign(new Error('refused'), { kind: 'refused', code: 'changed' }); },
    listen: () => () => {},
  });
  await new Promise((r) => setImmediate(r));
  const showing = body.querySelectorAll('.toast').filter((el) => el.classList.contains('on'));
  assert.equal(showing.length, 1);
  assert.match(showing[0].textContent, /^Fish pie was not saved: somebody changed .+ first$/);
});
