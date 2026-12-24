// The app itself in a headless Chrome, saving real data: what people do with it from end to end,
// which the tests of its parts cannot show.
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { join } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { startDev } from './cdp.mjs';

const ALEX = 'alex@example.com';
const SAM = 'sam@example.com';
const PHONE = { width: 390, height: 844 };
const LAPTOP = { width: 1280, height: 800 };

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const q = JSON.stringify;

/* ---------- the server and its people ---------- */

// A household of its own: a server on a new folder, which can be stopped and started again on the
// same folder and address, and the pages open on it.
async function household({ chrome, binary, root, folder }) {
  const data = mkdtempSync(join(folder, 'data-'));
  let dev = null;
  let port = '0';
  const pages = [];
  const home = {
    async start() {
      if (dev) return;
      dev = await startDev(binary, root, ['-app', '-data', data, '-port', port]);
      home.address = dev.address;
      port = new URL(dev.address).port;
    },
    async stop() {
      await dev?.stop();
      dev = null;
    },

    async state(email = ALEX) {
      const res = await fetch(`${home.address}/api/state`, { headers: { 'Dev-Email': email }, signal: AbortSignal.timeout(10000) });
      assert.equal(res.status, 200, 'reading the household');
      return res.json();
    },
    async send(type, args, email = ALEX) {
      const me = (await home.state(email)).me.id;
      const res = await fetch(`${home.address}/api/commands`, {
        method: 'POST',
        headers: { 'Dev-Email': email, 'Content-Type': 'application/json' },
        body: q({ id: crypto.randomUUID(), type, for: me, args }),
        signal: AbortSignal.timeout(10000),
      });
      assert.equal(res.status, 200, `${type}: ${res.status === 200 ? '' : await res.text()}`);
      return (await res.json()).snapshot;
    },

    async page(hash = '', { email = ALEX, size = PHONE, dark } = {}) {
      const page = await chrome.newPage({ ...size, dark, headers: { 'Dev-Email': email }, apart: true });
      pages.push(page);
      await load(page, `${home.address}/${hash}`);
      return page;
    },
    // Closes the pages and gives what they reported, without what the scenario brings about itself.
    async closePages(expected) {
      const errors = [];
      for (const page of pages.splice(0)) {
        // Chrome drops a request when the machine's network interfaces change, which is no fault of
        // the page: what it was sending it sends again, and the scenario waits for what it asked for.
        errors.push(...page.errors.filter((e) => !e.includes('ERR_NETWORK_CHANGED') && !expected?.test(e)));
        await page.close();
      }
      return errors;
    },
  };
  await home.start();
  return home;
}

async function load(page, address) {
  const url = new URL(address);
  for (let attempt = 1; ; attempt++) {
    // The query makes each try a fresh load instead of a move within the page.
    url.searchParams.set('try', attempt);
    await page.open(url.href);
    try {
      await page.until("document.documentElement.dataset.mounted === 'true'", 'the page to start');
      return;
    } catch (err) {
      // Chrome drops a load when the machine's network interfaces change, which is no fault of the page.
      if (attempt === 4 || !page.errors.some((e) => e.includes('ERR_NETWORK_CHANGED'))) throw err;
      page.errors = page.errors.filter((e) => !e.includes('ERR_NETWORK_CHANGED'));
    }
  }
}

/* ---------- what a person sees and does ---------- */

// The page on top, or the home screen under it. A page on its way out is neither.
const TOP = `([...document.querySelectorAll('#pages > .page:not(.leave)')].at(-1) ?? document.querySelector('#app'))`;
const SHEET = `document.querySelector('#layer .bsheet:not([inert])')`;

// The first element the selector finds whose text or label holds the words, as an expression.
const the = (selector, words = '') => `[...document.querySelectorAll(${q(selector)})].find((el) =>
  el.getClientRects().length && !el.closest('[inert]') && (el.textContent + ' ' + (el.getAttribute('aria-label') ?? '')).includes(${q(words)}))`;

const sees = (page, words, where = TOP) => page.until(`${where}?.innerText.includes(${q(words)})`, `"${words}"`);

// Where to press on an element, once it has stopped moving and nothing lies over it.
const PLACE = `(el) => {
  if (!el) return null;
  el.scrollIntoView({ block: 'nearest' });
  if (document.getAnimations().some((a) => a.playState === 'running' && a.effect.getTiming().iterations !== Infinity
    && a.effect.target?.contains(el))) return null;
  const box = el.getBoundingClientRect();
  const at = { x: box.x + box.width / 2, y: box.y + box.height / 2 };
  // What has only just appeared may not have started to move, so it has to be found twice in a place.
  const last = el.foundAt;
  el.foundAt = at.x + ' ' + at.y;
  return box.width && el.foundAt === last && el.contains(document.elementFromPoint(at.x, at.y)) ? at : null;
}`;

const aim = (page, selector, words) =>
  page.until(`(${PLACE})(${the(selector, words)})`, `${selector} "${words ?? ''}" to be pressed`);
const press = async (page, selector, words) => page.press(await aim(page, selector, words));
const fill = async (page, selector, text) => {
  await press(page, selector);
  await page.type(text);
};
const back = (page) => press(page, '#pages > .page:not(.leave) .back');

// The open page has not been loaded again while this is still there.
const stamp = (page) => page.run('window.sinceOpened = true');
const stamped = async (page) => assert.ok(await page.run('window.sinceOpened === true'), 'the page was loaded again');

const dishNamed = (state, name) => state.dishes.find((d) => d.name === name && !d.removed);
const mealOn = (state, date, slot) => state.days.find((d) => d.date === date).meals.find((m) => m.slot === slot)?.dish;
const rowNamed = (state, name) => state.shop.filter((r) => r.name.toLowerCase() === name.toLowerCase());
const stocked = (state, name) => state.kitchen.filter((i) => i.name.toLowerCase() === name.toLowerCase());

// Waits for what the server holds to become what is expected, and says how it differs if it never does.
async function comes(read, expected) {
  const end = Date.now() + 15000;
  while (!isDeepStrictEqual(await read(), expected) && Date.now() < end) await sleep(100);
  assert.deepEqual(await read(), expected);
}

/* ---------- scenarios ---------- */

async function byHandAndKept(home) {
  const page = await home.page();
  await press(page, '#sheet button', 'Dishes');
  await press(page, '#pages button', 'Add a dish');
  await fill(page, '#pages input[aria-label="Name"]', 'Rice pot');
  await fill(page, '#pages input[aria-label="Ingredient"]', 'Rice');
  await fill(page, '#pages input[aria-label="Amount"]', '500 g');
  await press(page, '#pages .page-bar button', 'Save');

  await press(page, '#pages button', 'Add to the week');
  await press(page, '#layer .bsheet button', 'Add');
  await page.until(`!${SHEET}`, 'the dish to be placed');
  await back(page);
  await back(page);
  await sees(page, 'Rice pot');

  await press(page, '#sheet button', 'Shopping');
  await press(page, '.shop-item', 'Rice');
  await page.until(`${the('.shop-item', 'Rice')}?.getAttribute('aria-checked') === 'true'`, 'the tick');
  await back(page);
  await press(page, '#sheet button', 'Kitchen');
  await page.until(`${the('.k-row', 'Rice')}?.querySelector('input, .k-step, [role=group]')?.textContent.includes('500')`, '500 g of rice in the kitchen');
  // The server has it all before it is stopped.
  await comes(async () => {
    const state = await home.state();
    return [rowNamed(state, 'Rice').map((r) => r.ticked), stocked(state, 'Rice').length];
  }, [[true], 1]);
  assert.deepEqual(await home.closePages(), [], 'the page reported errors');

  const before = await home.state();
  await home.stop();
  await home.start();
  const after = await home.state();
  assert.notEqual(after.epoch, before.epoch, 'the app was not started again');

  const again = await home.page('#dishes');
  await sees(again, 'Rice pot');
  await load(again, `${home.address}/?home`);
  await sees(again, 'Rice pot');
  await press(again, '#sheet button', 'Shopping');
  await again.until(`${the('.shop-item', 'Rice')}?.getAttribute('aria-checked') === 'true'`, 'the tick after the restart');
  await back(again);
  await press(again, '#sheet button', 'Kitchen');
  // Home says "Rice pot", so the kitchen has to be on top first.
  await again.until(`${TOP}.getAttribute('aria-label') === 'Kitchen'`, 'the kitchen');
  await sees(again, 'Rice');
  assert.deepEqual(stocked(after, 'Rice'), stocked(before, 'Rice'));
  assert.equal(mealOn(after, after.today, 'main'), dishNamed(after, 'Rice pot').id);
}

async function claudesDoor(home) {
  const page = await home.page('#dishes');
  await stamp(page);
  assert.ok(!(await page.run(`document.body.innerText.includes('Miso noodles')`)));

  const res = await fetch(`${home.address}/mcp`, {
    method: 'POST',
    headers: { 'Dev-Email': ALEX, 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream' },
    body: q({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'add_dish', arguments: {
      name: 'Miso noodles', kcal: 520, suits: ['breakfast'], ingredients: [{ name: 'Noodles', amount: '100 g' }],
    } } }),
    signal: AbortSignal.timeout(10000),
  });
  assert.equal(res.status, 200);
  const answer = await res.json();
  assert.ok(answer.result && !answer.result.isError, q(answer));

  await page.until(`${the('#pages .row', 'Miso noodles')}?.textContent.includes('Estimated')`, 'the new dish, marked Estimated');
  await stamped(page);
  await press(page, '#pages .row', 'Miso noodles');
  // The list under it says the same of the dish.
  await page.until(`${TOP}.getAttribute('aria-label') === 'Miso noodles'`, 'the page of the dish');
  await sees(page, 'Estimated');
  await press(page, '#pages button', 'Add to the week');
  await press(page, '#layer .bsheet [role=radio]', 'Breakfast');
  await press(page, '#layer .bsheet button.block', 'Add');
  await page.until(`!${SHEET}`, 'the dish to be placed');
  const state = await home.state();
  assert.equal(mealOn(state, state.today, 'breakfast'), dishNamed(state, 'Miso noodles').id);
}

async function twoPeople(home) {
  const { today } = await home.state(SAM);
  await home.send('dish.create', { id: 'stew', name: 'Lentil stew', kcal: 400 });
  await home.send('meal.put', { date: today, slot: 'other', dish: 'stew', was: null });
  const alex = await home.page();
  const sam = await home.page('', { email: SAM });
  const calories = '#pages input[aria-label="Calories, kcal"]';
  const meal = `${the('#sheet .bd-meal', 'Lentil stew')}?.textContent`;
  await sam.until(`${meal}?.includes('400')`, 'the planned stew');
  await stamp(sam);

  await press(alex, '#sheet .bd-meal', 'Lentil stew');
  await press(alex, '#pages button', 'Edit');
  await fill(alex, calories, '450');
  await press(alex, '#pages .page-bar button', 'Save');
  await sam.until(`${meal}?.includes('450')`, "Alex's figure on Sam's page");
  await stamped(sam);

  // Both forms open on 450, and Sam's is the later save.
  await press(sam, '#sheet .bd-meal', 'Lentil stew');
  await press(sam, '#pages button', 'Edit');
  await sam.until(`document.querySelector(${q(calories)})?.value === '450'`, "Sam's form");
  await press(alex, '#pages button', 'Edit');
  await fill(alex, calories, '460');
  await press(alex, '#pages .page-bar button', 'Save');
  await alex.until(`!document.querySelector(${q(calories)})`, "Alex's save");

  await fill(sam, calories, '500');
  await press(sam, '#pages .page-bar button', 'Save');
  await sees(sam, 'Calories now: 460');
  assert.equal(await sam.run(`document.querySelector(${q(calories)}).value`), '500', 'what Sam typed is gone');
  assert.equal(dishNamed(await home.state(), 'Lentil stew').kcal, 460, 'the stale edit was saved');
}

async function oneLineForAFood(home) {
  const { today } = await home.state();
  for (const [id, name, amount, slot] of [['pancakes', 'Pancakes', '500 g', 'breakfast'], ['flatbread', 'Flatbread', '2 cups', 'main']]) {
    await home.send('dish.create', { id, name, serves: 1, ingredients: [{ name: 'Flour', amount }] });
    await home.send('meal.put', { date: today, slot, dish: id, was: null });
  }
  const page = await home.page('#shop');
  await page.until(`!!document.querySelector('.shop-item')`, 'the list');
  const rows = await page.run(`[...document.querySelectorAll('.shop-item')].map((el) =>
    [el.querySelector('.shop-name').textContent, el.querySelector('.shop-qty').textContent])`);
  assert.deepEqual(rows, [['Flour', '1 kg']]);
  await press(page, '.shop-item', 'Flour');
  await comes(async () => stocked(await home.state(), 'Flour').length, 1);
  await back(page);
  await press(page, '#sheet button', 'Kitchen');
  await sees(page, 'Flour');
  const [flour, ...more] = stocked(await home.state(), 'Flour');
  assert.equal(more.length, 0, 'two kitchen items of flour');
  assert.ok((flour.unit === 'kg' && flour.amount === 1) || (flour.unit === 'g' && flour.amount === 1000), `the kitchen holds ${q(flour)}`);
}

async function presses(home) {
  for (let i = 10; i < 34; i++) await home.send('shop.add', { name: `Jar ${i}`, amount: '1', list: 'delivery' });
  const page = await home.page('#shop', { size: { width: 390, height: 1300 } });
  await page.until(`document.querySelectorAll('.shop-item').length === 24`, 'the list');
  // A held row cuts off whatever sticks out of it.
  assert.ok(await page.run(`[...document.querySelectorAll('.shop-more')]
    .every((el) => el.getBoundingClientRect().right <= el.closest('.shop-row').getBoundingClientRect().right)`), 'a row menu button sticks out of its row');
  const ticked = async () => (await home.state()).shop.filter((r) => r.ticked).map((r) => r.row).sort();
  const landed = (rows) => comes(ticked, [...rows].sort());
  const resting = () => page.until(`!document.querySelector('.shop-row.held')`, 'the list to come to rest');
  // Where the unticked rows stand now, of those a press would reach.
  const open = () => page.run(`[...document.querySelectorAll('.shop-item[aria-checked=false]')].map((el) => {
    const box = el.getBoundingClientRect();
    const at = { id: el.dataset.id, x: box.x + box.width / 2, y: box.y + box.height / 2 };
    return el.contains(document.elementFromPoint(at.x, at.y)) ? at : null;
  }).filter(Boolean)`);
  const aimed = [];

  // The press that follows the one that closes the sheet is not made to wait for it to leave.
  await press(page, '.shop-more', 'Jar 16');
  const close = await aim(page, '#layer .bsheet button[aria-label=Close]');
  const under = await page.run(`(() => {
    const sheet = ${SHEET}.getBoundingClientRect();
    const el = [...document.querySelectorAll('.shop-item[aria-checked=false]')]
      .find((row) => row.getBoundingClientRect().top > sheet.top && row.getBoundingClientRect().bottom < innerHeight);
    if (!el) return null;
    const box = el.getBoundingClientRect();
    return { id: el.dataset.id, x: box.x + box.width / 2, y: box.y + box.height / 2 };
  })()`);
  assert.ok(under, 'no unticked row lies under the sheet');
  await page.press(close);
  await page.press(under);
  aimed.push(under.id);
  await landed(aimed);

  await resting();
  // A press on rows that have just moved is meant for what stood there before.
  await sleep(500);

  // Aimed all at once, as somebody running a finger down the list does.
  const down = (await open()).slice(0, 10);
  assert.equal(down.length, 10, 'ten rows in view');
  for (const row of down) {
    await page.press(row);
    aimed.push(row.id);
    await sleep(80);
  }
  await landed(aimed);

  // Each after the list has drawn itself again, on what then stands on top.
  await resting();
  for (let i = 0; i < 6; i++) {
    await sleep(1850);
    const [row] = await open();
    assert.ok(row, 'no unticked row in view');
    await page.press(row);
    aimed.push(row.id);
  }
  await landed(aimed);

  await resting();
  // A press on rows that have just moved is meant for what stood there before.
  await sleep(500);
  const scroll = `document.querySelector('#pages .page-scroll').scrollTop`;
  await page.run(`document.querySelector('#pages .page-scroll').scrollTop = 250`);
  const [top] = await open();
  const before = await page.run(scroll);
  assert.ok(before > 0, 'the list does not scroll');
  await page.press(top);
  aimed.push(top.id);
  await resting();
  await landed(aimed);
  assert.equal(await page.run(scroll), before, 'the list scrolled');
}

// What is closing lets the very next press through to what it was over.
async function pressAfterClosing(home) {
  const page = await home.page('');
  const door = await aim(page, '#sheet button', 'Kitchen');
  // Home slides back from the left as a page leaves it, so the point is one the door covers all the way.
  const width = await page.run(`${the('#sheet button', 'Kitchen')}.getBoundingClientRect().width`);
  const under = { x: door.x - width * 0.35, y: door.y };
  const opens = (after) => page.until(`location.hash === '#kitchen' && ${TOP}.getAttribute('aria-label') === 'Kitchen'`, `the kitchen to open after ${after}`);

  await press(page, '#sheet button', 'Shopping');
  const close = await aim(page, '#pages > .page:not(.leave) .back');
  await page.press(close);
  await page.press(under);
  await opens('closing a page');
  await back(page);
  await page.until(`!document.querySelector('#pages > .page')`, 'home alone');
  await still(page);

  await press(page, 'button[aria-label="Account"]');
  await sees(page, 'Your profile', 'document.querySelector(\'#layer\')');
  await still(page);
  // The press that closes the menu is on the way to the door, and the next one is for the door.
  await page.press(under);
  await page.press(under);
  await opens('closing the menu');
}

// On a laptop the header stands beside an open page, so what it holds has to work there.
async function headerBesidePage(home) {
  const page = await home.page('', { size: LAPTOP });
  const showing = (...titles) => page.until(`[...document.querySelectorAll('#pages > .page:not(.leave)')]
    .map((el) => el.getAttribute('aria-label')).join() === ${q(titles.join())}`, `the pages open to be ${q(titles)}`);
  const at = (hash) => page.until(`location.hash === ${q(hash)}`, `the address ${q(hash)}`);
  const choose = async (item) => {
    await press(page, '#hero button', 'Account');
    await press(page, '.pop-item', item);
  };

  await press(page, '#sheet button', 'Shopping');
  await showing('Shopping');
  await choose('Settings');
  await showing('Shopping', 'Settings');
  await choose('Household');
  await choose('Settings');
  await showing('Shopping', 'Settings');
  await at('#settings');
  await page.run('history.back()');
  await showing('Shopping');
  await at('#shop');

  await choose('Settings');
  await showing('Shopping', 'Settings');
  await press(page, '#hero button', 'Next week');
  await showing();
  await sees(page, 'Next week', `document.querySelector('#hero-title')`);
  await at('');

  await press(page, '#sheet button', 'Shopping');
  await showing('Shopping');
  await press(page, '#hero button', 'This week');
  await showing();
  await sees(page, 'Week so far', `document.querySelector('#hero-title')`);
  // Twice: the day already shown is shown again, not left.
  for (let i = 0; i < 2; i++) {
    await press(page, '#sheet button', 'Shopping');
    await showing('Shopping');
    await press(page, '#hero .bd-col.pick');
    await showing();
    await page.until(`location.hash.startsWith('#day/')`, 'the address of the day');
  }

  await press(page, '#sheet button', 'Shopping');
  await showing('Shopping');
  const inReach = () => page.run(`['#hero button', '#sheet button'].map((s) => !document.querySelector(s).closest('[inert]'))`);
  assert.deepEqual(await inReach(), [true, false], 'the header alone is in reach beside a page');
  for (const [size, expected] of [[PHONE, [false, false]], [LAPTOP, [true, false]]]) {
    await page.send('Emulation.setDeviceMetricsOverride', { ...size, deviceScaleFactor: 1, mobile: false });
    await comes(inReach, expected);
  }
}

// Where every row and button of the screen stands, by what it says.
const LAYOUT = `[...${TOP}.querySelectorAll('button, input, li, .row, .k-row, .bd-meal')]
  .filter((el) => !el.closest('.bar-notice') && el.getClientRects().length)
  .map((el) => {
    const { x, y, width, height } = el.getBoundingClientRect();
    const says = el.textContent.replace('Not saved', '') || el.getAttribute('aria-label') || '';
    return [el.localName + ' ' + says, [x, y, width, height].map(Math.round).join(' ')];
  })`;

// The controls that stood somewhere and now do not.
async function moved(page, before) {
  const now = new Set((await page.run(LAYOUT)).map(q));
  return before.filter((entry) => !now.has(q(entry))).map(([what, box]) => `${what} at ${box}`);
}

const still = (page) => page.until(`!document.getAnimations().some((a) => a.playState === 'running'
  && a.effect.getTiming().iterations !== Infinity)`, 'the screen to be still');

async function serverGoneAway(home) {
  await home.send('dish.create', { id: 'soup', name: 'Bean soup', kcal: 300, ingredients: [{ name: 'Beans', amount: '400 g' }, { name: 'Leeks', amount: '2' }] });
  const { today } = await home.state();
  await home.send('meal.put', { date: today, slot: 'main', dish: 'soup', was: null });
  await home.send('kitchen.create', { id: 'eggs', name: 'Eggs', place: 'fridge', kind: 'count', amount: 6, unit: '' });
  await home.send('kitchen.create', { id: 'milk', name: 'Milk', place: 'fridge', kind: 'count', amount: 2, unit: 'l' });

  const screens = {};
  for (const [name, hash] of [['home', ''], ['week', `#day/${today}`], ['dish', '#dish/soup'], ['shopping', '#shop'], ['kitchen', '#kitchen']]) {
    const page = await home.page(hash);
    await sees(page, name === 'shopping' ? 'Leeks' : name === 'kitchen' ? 'Eggs' : 'Bean soup');
    await page.settled();
    await still(page);
    screens[name] = { page, before: await page.run(LAYOUT) };
  }

  await home.stop();
  const shifted = [];
  for (const [name, { page, before }] of Object.entries(screens)) {
    await sees(page, 'Offline', `document.body`);
    await still(page);
    shifted.push(...(await moved(page, before)).map((what) => `${name}: ${what}`));
  }
  assert.deepEqual(shifted, [], 'moved when the server went away');

  const { page, before } = screens.kitchen;
  await press(page, 'button[aria-label="One more Eggs"]');
  await sees(page, 'Not saved', `${the('.k-row', 'Eggs')}`);
  const sign = await page.run(`(() => {
    const el = ${TOP}.querySelector('.page-bar .bar-notice');
    const words = el.querySelector('span:not(.icon)');
    const outer = el.getBoundingClientRect();
    const retry = el.querySelector('button').getBoundingClientRect();
    return {
      lines: Math.round(words.getBoundingClientRect().height / parseFloat(getComputedStyle(words).lineHeight)),
      margins: [retry.top - outer.top, outer.bottom - retry.bottom, outer.right - retry.right].map(Math.round),
    };
  })()`);
  assert.deepEqual(sign, { lines: 1, margins: [4, 4, 4] }, 'the offline sign');
  const others = before.filter(([what]) => !what.includes('Eggs'));
  assert.ok(others.some(([what]) => what.includes('Milk')), 'nothing lies under the marked row');
  await still(page);
  assert.deepEqual(await moved(page, others), [], 'moved when a change was marked');
  // A press holds the rows at their heights for a while, which hides one that has grown.
  await page.until(`!document.querySelector('.k-row.held')`, 'the rows to be let go');
  await still(page);
  assert.deepEqual(await moved(page, others), [], 'moved once the marked row was let go');

  await home.start();
  // The waits between tries have grown while the server was away.
  await page.until(`!document.body.innerText.includes('Not saved') && !document.body.innerText.includes('Offline')`,
    'the change to be saved', 45000);
  const eggs = async () => stocked(await home.state(), 'Eggs').map((i) => i.amount);
  await comes(eggs, [7]);
  await sentOnce(page, eggs, [7]);

  // The server takes the next step and its answer never arrives.
  let lost = 0;
  const lose = (m) => {
    if (m.sessionId !== page.sessionId || m.method !== 'Fetch.requestPaused') return;
    const { requestId } = m.params;
    if (lost++) page.send('Fetch.continueRequest', { requestId });
    else page.send('Fetch.failRequest', { requestId, errorReason: 'ConnectionReset' });
  };
  page.browser.listeners.add(lose);
  await page.send('Fetch.enable', { patterns: [{ urlPattern: '*/api/commands', requestStage: 'Response' }] });
  await press(page, 'button[aria-label="One more Eggs"]');
  await comes(eggs, [8]);
  // The page sends again by itself, soon enough that its mark may be gone before it is looked for.
  await comes(() => lost, 2);
  await page.until(`!document.body.innerText.includes('Not saved')`, 'the change to be sent again');
  await sentOnce(page, eggs, [8]);
  assert.equal(lost, 2, 'not sent twice over the wire');
  page.browser.listeners.delete(lose);
}

// A step sent twice would be counted again after the first is seen.
async function sentOnce(page, read, expected) {
  await page.settled();
  await sleep(1000);
  assert.deepEqual(await read(), expected);
}

async function manyDishes(home) {
  for (let from = 0; from < 300; from += 10) {
    await Promise.all(Array.from({ length: 10 }, (_, i) => {
      const n = String(from + i).padStart(3, '0');
      return home.send('dish.create', { id: `d${n}`, name: `Dish ${n}`, kcal: 100 + from + i, ingredients: [{ name: `Food ${n}`, amount: '100 g' }] });
    }));
  }
  const page = await home.page('#dishes');
  const rows = `document.querySelectorAll('#pages .rows .row').length`;
  await page.until(`${rows} === 300`, '300 dishes');
  await fill(page, '#pages input[type=search]', 'dish 13');
  await page.until(`${rows} === 10`, 'the ten that match');
  await fill(page, '#pages input[type=search]', 'dish 137');
  await page.until(`${rows} === 1`, 'the one that matches');
  await press(page, '#pages .row', 'Dish 137');
  await sees(page, 'Food 137');
}

/* ---------- what was eaten ---------- */

const addDays = (date, n) => new Date(Date.parse(date) + n * 864e5).toISOString().slice(0, 10);

// The household's zone is held at UTC, so that its today does not hang on where the tests run.
async function planned(home, meals, daysAgo = 0) {
  await home.send('me.profile', { timeZone: 'UTC' });
  const date = addDays((await home.state()).today, -daysAgo);
  for (const [slot, name, kcal] of meals) {
    await home.send('dish.create', { id: slot, name, kcal });
    await home.send('meal.put', { date, slot, dish: slot, was: null });
  }
  return date;
}

const rowOf = (name) => the('#sheet .bd-meal', name);
const marked = (page, name) => page.run(`${rowOf(name)}.querySelector('.bd-mark').getAttribute('aria-pressed')`);
const tick = (page, name) => press(page, '#sheet button.bd-mark', name);
const rowSays = (page, name, words) => sees(page, words, rowOf(name));
const rowSaved = (page, name) => page.until(`!${rowOf(name)}.innerText.includes('Not saved')`, `${name} to be saved`, 45000);
const summary = (page, words) => sees(page, words, `document.querySelector('#hero')`);
const totals = (page, words) => sees(page, words, `document.querySelector('#sheet .bd-totals')`);
// Where the calories' bar and the day's column are heading, whatever they are passing through now.
const filled = (page) => page.run(`[
  ...[...document.querySelector('#sheet .bd-tot .track')?.children ?? []].map((el) => parseFloat(el.style.width)),
  parseFloat(document.querySelector('#hero .bd-col[aria-current] .bd-bar').style.getPropertyValue('--eat')),
]`);
const records = async (home, email) => (await home.state(email)).eaten;
const recorded = async (home, email) => (await records(home, email)).map((r) => [r.name, r.state, r.portion]).sort();

// Picks another dish in the sheet of a meal, for oneself or for everyone.
async function swap(page, meal, dish, everyone) {
  await press(page, '#sheet button.bd-edit', meal);
  await press(page, '#layer .bsheet [role=radio]', 'Other');
  if (everyone) await press(page, '#layer .bsheet [role=radio]', 'Everyone');
  await press(page, '#layer .bsheet .eat-pick', dish);
  await press(page, '#layer .bsheet button.primary', everyone ? 'Change the plan' : 'Save');
  await page.until(`!${SHEET}`, 'the sheet to close');
}

async function addExtra(page, name) {
  await press(page, '#sheet button', 'Something extra');
  await fill(page, '#layer .bsheet input[aria-label="What it was"]', name);
  await press(page, '#layer .bsheet [role=radio]', 'Medium');
  await press(page, '#layer .bsheet button.primary', 'Add');
  await page.until(`!${SHEET}`, 'the sheet to close');
}

// Holds what the page sends before the server hears it, until the function given back is called.
async function holdSaving(page) {
  const held = [];
  const listen = (m) => {
    if (m.sessionId === page.sessionId && m.method === 'Fetch.requestPaused') held.push(m.params.requestId);
  };
  page.browser.listeners.add(listen);
  await page.send('Fetch.enable', { patterns: [{ urlPattern: '*/api/commands', requestStage: 'Request' }] });
  return async () => {
    page.browser.listeners.delete(listen);
    // One the page has since given up, as by loading again, is no longer there to let go.
    for (const requestId of held) await page.send('Fetch.continueRequest', { requestId }).catch(() => {});
    await page.send('Fetch.disable');
  };
}

async function partOfToday(home) {
  const today = await planned(home, [['breakfast', 'Morning oats', 300], ['main', 'Big stew', 900], ['other', 'Small soup', 200]]);
  await home.send('dish.create', { id: 'noodles', name: 'Noodle cup', kcal: 500 });
  const page = await home.page(`#day/${today}`);
  await summary(page, '0 of 1 days ticked');

  await tick(page, 'Morning oats');
  await swap(page, 'Small soup', 'Noodle cup');
  await rowSays(page, 'Noodle cup', 'Planned: Small soup');
  await totals(page, '900 still planned');
  await summary(page, '0 of 1 days ticked');
  assert.equal(await marked(page, 'Big stew'), 'false');
  const part = await filled(page);
  assert.ok(part.every((width) => width > 0 && width < 100), `eaten, planned and the day's bar: ${q(part)}`);

  await tick(page, 'Big stew');
  await summary(page, '1 of 1 days ticked');
  await summary(page, '1,700');
  await totals(page, 'The plan was 1,400 kcal, so 300 more');
  assert.deepEqual(await filled(page), [100, 0, 100]);
  await comes(() => recorded(home), [['Big stew', 'eaten', 1], ['Morning oats', 'eaten', 1], ['Noodle cup', 'eaten', 1]]);
  assert.equal(mealOn(await home.state(), today, 'other'), 'other', 'one person\'s swap changed the plan');
}

async function tickAllAndUndo(home) {
  const day = await planned(home, [['breakfast', 'Morning oats', 400], ['main', 'Big stew', 600]], 7);
  const page = await home.page(`#day/${day}`);
  await summary(page, '0 of 1 days ticked');
  await totals(page, '1,000 not ticked');

  await press(page, '#sheet button', 'Tick all');
  await summary(page, '1 of 1 days ticked');
  await summary(page, '1,000');
  await comes(async () => (await records(home)).length, 2);

  await press(page, '.toast button', 'Undo');
  await summary(page, '0 of 1 days ticked');
  await totals(page, '1,000 not ticked');
  await comes(() => records(home), []);
}

async function halfAndExtra(home) {
  const today = await planned(home, [['breakfast', 'Morning oats', 400], ['main', 'Big stew', 600]]);
  const page = await home.page(`#day/${today}`);
  await press(page, '#sheet button.bd-edit', 'Big stew');
  await press(page, '#layer .bsheet [role=radio]', '½');
  await press(page, '#layer .bsheet button.primary', 'Save');
  await page.until(`!${SHEET}`, 'the sheet to close');
  await addExtra(page, 'Toffee');

  await totals(page, '900 kcal');
  await totals(page, '400 still planned');
  await totals(page, 'The plan was 1,000 kcal, so 300 more');
  await rowSays(page, 'Toffee', 'Rough estimate');
  await comes(() => recorded(home), [['Big stew', 'eaten', 0.5], ['Toffee', 'eaten', 1]]);
}

async function savedLater(home) {
  const today = await planned(home, [['breakfast', 'Morning oats', 300], ['main', 'Big stew', 600]]);
  const page = await home.page(`#day/${today}`);
  await rowSays(page, 'Morning oats', 'kcal');

  await home.stop();
  await sees(page, 'Offline', 'document.body');
  await tick(page, 'Morning oats');
  await rowSays(page, 'Morning oats', 'Not saved');

  // Nothing gets through until the page has been loaded again, so what it then shows it has kept itself.
  let release = await holdSaving(page);
  await home.start();
  // An address it was not loaded from, or the move would be one within the page.
  await load(page, `${home.address}/?again#day/${today}`);
  await rowSays(page, 'Morning oats', 'Not saved');
  assert.equal(await marked(page, 'Morning oats'), 'true');
  assert.deepEqual(await records(home), [], 'saved while held');
  await release();
  await rowSaved(page, 'Morning oats');
  await comes(() => recorded(home), [['Morning oats', 'eaten', 1]]);

  release = await holdSaving(page);
  await tick(page, 'Big stew');
  await rowSays(page, 'Big stew', 'Not saved');
  await page.run(`new MutationObserver(() => { if (!${rowOf('Big stew')}?.innerText.includes('Not saved')) window.looked = true; })
    .observe(document.querySelector('#sheet'), { subtree: true, childList: true, characterData: true })`);
  // Word from the server draws the page again, with the mark still on its way.
  await home.send('dish.create', { id: 'late', name: 'Late soup', kcal: 100 });
  await home.send('meal.put', { date: today, slot: 'other', dish: 'late', was: null });
  await rowSays(page, 'Late soup', 'kcal');
  assert.ok(!(await page.run('window.looked')), 'an unsaved mark looked saved');
  assert.equal((await records(home)).length, 1, 'saved while held');
  await release();
  await rowSaved(page, 'Big stew');
  await comes(async () => (await records(home)).length, 2);
}

async function onlyMine(home) {
  const today = await planned(home, [['breakfast', 'Morning oats', 300], ['main', 'Big stew', 600], ['other', 'Small soup', 200]]);
  await home.send('dish.create', { id: 'noodles', name: 'Noodle cup', kcal: 500 });
  await home.send('dish.create', { id: 'pie', name: 'Fish pie', kcal: 700 });
  const sam = await home.page(`#day/${today}`, { email: SAM });
  const alex = await home.page(`#day/${today}`);

  await tick(alex, 'Morning oats');
  await swap(alex, 'Big stew', 'Noodle cup');
  await addExtra(alex, 'Secret toffee');
  await comes(async () => (await records(home)).length, 3);
  assert.equal(mealOn(await home.state(), today, 'main'), 'main', 'a record changed the plan');
  await swap(alex, 'Small soup', 'Fish pie', true);

  // The plan changed after the records were made, so a page that shows it has heard everything up to then.
  await rowSays(sam, 'Fish pie', 'kcal');
  await rowSays(alex, 'Fish pie', 'kcal');
  assert.equal(await sam.run(`document.querySelectorAll('#sheet .bd-mark[aria-pressed=true]').length`), 0, 'a mark of another person');
  const shown = await sam.run('document.body.textContent');
  for (const theirs of ['Secret toffee', 'Noodle cup']) assert.ok(!shown.includes(theirs), `Sam's page shows ${theirs}`);
  // The answer to Sam's own change carries the household as Sam gets it.
  const sent = await home.send('shop.add', { name: 'Salt', amount: '1', list: 'delivery' }, SAM);
  for (const got of [sent, await home.state(SAM)]) {
    assert.deepEqual(got.eaten, []);
    assert.ok(!q(got).includes('Secret toffee'), 'Sam is sent what Alex ate');
  }
  assert.equal(mealOn(sent, today, 'other'), 'pie');
  assert.equal((await records(home)).length, 3);
}

// Presses Tab until what has the focus is the control that says the words.
async function tabTo(page, words) {
  for (let i = 0; i < 60; i++) {
    await page.key('Tab');
    const says = await page.run(`(document.activeElement.getAttribute('aria-label') ?? '') + ' ' + document.activeElement.textContent`);
    if (says.includes(words)) return;
  }
  assert.fail(`Tab never reached "${words}"`);
}

async function keysWeeksAndSizes(home) {
  const today = await planned(home, [['breakfast', 'Morning oats', 300], ['main', 'Big stew', 600]]);
  const page = await home.page(`#day/${today}`);
  const inSheet = () => page.until(`${SHEET}?.contains(document.activeElement)`, 'the focus in the sheet');

  await aim(page, '#sheet button.bd-edit', 'Big stew');
  await tabTo(page, 'Change Big stew');
  await page.key('Enter');
  await inSheet();
  await tabTo(page, 'Skipped');
  await page.key(' ');
  await tabTo(page, 'Save');
  await page.key('Enter');
  await page.until(`!${SHEET}`, 'the sheet to close');
  await rowSays(page, 'Big stew', 'Skipped');
  await comes(() => recorded(home), [['Big stew', 'skipped', 1]]);

  await page.until(`document.activeElement.getAttribute('aria-label') === 'Change Big stew'`, 'the focus back on the pencil');
  await page.key('Enter');
  await inSheet();
  await page.key('Escape');
  await page.until(`!${SHEET}`, 'the sheet to close');

  // A week back is last week, whichever day this is.
  for (let ago = 1; ago <= 7; ago++) {
    await press(page, '#sheet button[aria-label="Previous day"]');
    await page.until(`location.hash === '#day/${addDays(today, -ago)}'`, `${ago} days back`);
  }
  await summary(page, 'Week of');

  for (const size of [PHONE, LAPTOP]) {
    for (const dark of [false, true]) {
      const where = `${size.width} wide, ${dark ? 'dark' : 'light'}`;
      const other = await home.page(`#day/${today}`, { size, dark });
      const fits = () => other.run(`[document.documentElement, document.querySelector('#sheet'), ${SHEET}?.querySelector('.bsheet-body')]
        .every((el) => !el || el.scrollWidth <= el.clientWidth)`);
      await totals(other, 'still planned');
      assert.ok(await fits(), `the day scrolls sideways, ${where}`);
      await press(other, '#sheet button.bd-edit', 'Morning oats');
      await press(other, '#layer .bsheet [role=radio]', 'Other');
      await still(other);
      assert.ok(await fits(), `the sheet scrolls sideways, ${where}`);
    }
  }
}

// The scenarios of one group share a household, each with dishes and meals of its own.
const GROUPS = [
  [
    ['a dish added by hand is planned, bought and kept over a restart', byHandAndKept],
    ['a dish added through MCP appears on an open page and is planned there', claudesDoor],
    // The server refusing the stale edit is what is asked of it.
    ["two people see each other's changes, and a stale edit is refused", twoPeople, /status of 409/],
  ],
  [['a food measured in two ways is one row, bought into the kitchen', oneLineForAFood]],
  [['presses on the shopping list all land', presses]],
  [['a press straight after closing lands on what was underneath', pressAfterClosing]],
  [["the header's buttons work beside an open page on a laptop", headerBesidePage]],
  [['with the server gone nothing moves, and a change is saved once later', serverGoneAway, /net::ERR_/]],
  [['300 dishes are listed, searched and opened', manyDishes]],
  [["today part marked fills the bar and waits for the last meal to be averaged", partOfToday]],
  [['a past day joins the average with Tick all and leaves it with Undo', tickAllAndUndo]],
  [['half a portion and a typed extra are counted against the plan', halfAndExtra]],
  [['a mark not yet saved says so, is kept over a reload and saves by itself', savedLater, /net::ERR_/]],
  [['what one person ate stays theirs, and Everyone changes the plan for both', onlyMine]],
  [['meals are recorded by keyboard, last week is reached and every size fits', keysWeeksAndSizes]],
];

export async function runScenarios(tools) {
  const problems = [];
  let passed = 0;
  for (const group of GROUPS) {
    const home = await household(tools);
    try {
      for (const [name, scenario, expected] of group) {
        const began = Date.now();
        const found = [];
        try {
          await home.start();
          await scenario(home);
        } catch (err) {
          found.push(err.message);
        }
        found.push(...(await home.closePages(expected)));
        if (!found.length) passed++;
        problems.push(...found.map((f) => `${name}: ${f}`));
        console.log(`${found.length ? 'FAILED' : 'passed'} in ${((Date.now() - began) / 1000).toFixed(1)} s: ${name}`);
      }
    } finally {
      await home.stop();
    }
  }
  return { problems, passed };
}
