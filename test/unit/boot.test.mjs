import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';

import { body } from './page.mjs';

const { run } = await import('../../app/js/boot.js');
const store = await import('../../app/js/store.js');

const example = JSON.parse(readFileSync(new URL('../../internal/planner/testdata/snapshot.json', import.meta.url), 'utf8'));
const settle = () => new Promise((r) => setImmediate(r));

test('a plan with no dishes to choose from says that, not that something was not saved', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const empty = { ...example, days: example.days.map((d) => ({ ...d, meals: [] })) };
  await run({
    keeps: false,
    load: async () => structuredClone(empty),
    send: async () => { throw Object.assign(new Error('refused'), { kind: 'refused', code: 'no-dishes' }); },
    listen: () => () => {},
  });
  const said = [];
  store.onNotice(({ message }) => said.push(message));
  body.querySelector('[data-f="plan"]').click();
  await settle();
  assert.equal(said.length, 1, 'the store did not give its general message');
  const showing = body.querySelectorAll('.toast').filter((el) => el.classList.contains('on'));
  // The way to the dishes is in the same message.
  assert.deepEqual(showing.map((el) => el.textContent), ['No dishes to plan withDishes']);
});
