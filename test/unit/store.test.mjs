import { test } from 'node:test';
import assert from 'node:assert/strict';

// The store listens to the window it finds when it loads.
globalThis.window = new EventTarget();
globalThis.location = { hash: '' };
const store = await import('../../app/js/store.js');

test('a change of route alone redraws nothing', () => {
  let drawn = 0;
  const stop = store.subscribe(() => { drawn++; });
  location.hash = '#shop';
  window.dispatchEvent(new Event('hashchange'));
  stop();
  assert.equal(drawn, 0);
});
