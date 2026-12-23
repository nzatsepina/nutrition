// The development preview: the page on an invented household, in the state the address asks for.
import { run } from '../app/js/boot.js';
import { parseHash, start } from '../app/js/store.js';
import { previewSource } from './source.js';

let flag = parseHash(location.hash).flag;
let source = previewSource(flag);

// A route change must not wipe ticks and counts; only a different state flag starts over.
addEventListener('hashchange', () => {
  const next = parseHash(location.hash).flag;
  if (next === flag) return;
  flag = next;
  source = previewSource(flag);
  start(source);
});

export const goOnline = () => source.goOnline();

run(source);
