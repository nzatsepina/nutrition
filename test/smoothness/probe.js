// Runs inside the page being measured. It takes one target per page load, so that the first open of
// each is a cold one, sends the figures to the runner and reloads for the next.
(async () => {
  const query = new URLSearchParams(location.search);
  if (!query.has('__t')) return;

  const $ = (selector) => document.querySelector(selector);
  const sleep = (ms) => new Promise((ok) => setTimeout(ok, ms));
  const go = (hash) => () => { location.hash = hash; };
  const click = (selector) => () => $(selector).click();
  const page = (name, hash) => ({ name, open: go(hash), shown: '.page:not(.leave)', close: click('.page:not(.leave) .back') });
  const sheet = (name, open, before) => ({ name, before, open, shown: '.bsheet.on', close: click('.bsheet.on [aria-label="Close"]') });
  const TARGETS = [
    page('dish', '#dish/oats'),
    sheet('vitamins', go('#vitamins/2026-12-23')),
    page('dishes', '#dishes'),
    page('new dish', '#dish-new'),
    page('edit dish', '#dish-edit/oats'),
    sheet('dish to week', go('#dish-day/oats')),
    // A week is redrawn in place with nothing sliding in, so only the gaps between frames count.
    { name: 'next week', still: true, open: click('.bd-weekstep'), shown: '.bd-problem', close: click('.bd-weekstep') },
    page('shopping', '#shop'),
    page('kitchen', '#kitchen'),
    sheet('add item', click('.k-add'), '#kitchen'),
    sheet('edit item', click('.k-name'), '#kitchen'),
    { name: 'account menu', open: click('.ac-btn'), shown: '.pop:not(.closing)', close: click('.pop-catch') },
    page('profile', '#profile'),
    page('time zone', '#zone'),
    page('goals', '#goals'),
    sheet('add supplement', go('#supplement'), '#goals'),
    sheet('edit supplement', go('#supplement/multivitamin'), '#goals'),
    page('household', '#household'),
    page('settings', '#settings'),
  ];
  // A supplement may open as a page or as a sheet: take whichever is there.
  for (const t of TARGETS.filter((x) => x.name.endsWith('supplement'))) {
    t.shown = '.bsheet.on, .page:not(.leave) ~ .page:not(.leave)';
    t.close = () => ($('.bsheet.on [aria-label="Close"]') || [...document.querySelectorAll('.page:not(.leave) .back')].at(-1)).click();
  }

  const only = (query.get('__only') || '').split(',').filter(Boolean);
  const targets = only.length ? TARGETS.filter((t) => only.some((o) => t.name.includes(o))) : TARGETS;
  const index = Number(query.get('__t'));
  const send = (body) => fetch('/__result', { method: 'POST', body: JSON.stringify(body) });

  if (index >= targets.length) {
    const gl = document.createElement('canvas').getContext('webgl');
    const info = gl?.getExtension('WEBGL_debug_renderer_info');
    const renderer = info ? gl.getParameter(info.UNMASKED_RENDERER_WEBGL) : '';
    await send({ done: true, width: innerWidth, height: innerHeight, scale: devicePixelRatio, software: !gl || /swiftshader|basic render|llvmpipe/i.test(renderer) });
    return;
  }

  const tasks = [];
  const observer = new PerformanceObserver((list) => tasks.push(...list.getEntries()));
  observer.observe({ type: 'longtask' });

  // Something that ends is moving: the shimmer and other endless animations do not count.
  const moving = () => document.getAnimations().some((a) => Number.isFinite(a.effect.getComputedTiming().endTime) && a.playState === 'running');

  // Acts, then follows every frame until what it set moving has come to rest.
  const measure = async (action) => {
    tasks.length = 0;
    observer.takeRecords();
    const start = performance.now();
    let last = start;
    let gap = 0;
    let from = 0;
    let to = 0;
    let frames = 0;
    action();
    await new Promise((done) => {
      const frame = () => {
        const now = performance.now();
        gap = Math.max(gap, now - last);
        if (moving()) {
          if (!from) from = now; else { frames++; to = now; }
        }
        last = now;
        if ((now - start > 800 && !moving()) || now - start > 2000) done(); else requestAnimationFrame(frame);
      };
      requestAnimationFrame(frame);
    });
    await sleep(50);
    tasks.push(...observer.takeRecords());
    // Nothing seen moving counts as no frames at all, so it cannot pass unnoticed.
    return { fps: to > from ? (frames * 1000) / (to - from) : 0, gap, task: Math.max(0, ...tasks.map((t) => t.duration)) };
  };

  const target = targets[index];
  const result = { name: target.name, still: target.still, open: [], close: [] };
  try {
    for (let i = 0; document.documentElement.dataset.mounted !== 'true'; i++) {
      if (i > 200) throw new Error('the page never finished loading');
      await sleep(50);
    }
    await document.fonts.ready;
    if (target.before) location.hash = target.before;
    await sleep(900);
    for (let i = 0; i < Number(query.get('__cycles')); i++) {
      result.open.push(await measure(target.open));
      if (!$(target.shown)) throw new Error('it did not open');
      result.close.push(await measure(target.close));
      if ($(target.shown)) throw new Error('it did not close');
    }
  } catch (err) {
    result.error = err.message;
  }
  await send(result);
  query.set('__t', index + 1);
  location.replace(`${location.pathname}?${query}`);
})();
