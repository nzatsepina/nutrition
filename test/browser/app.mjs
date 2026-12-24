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

    async page(hash = '', { email = ALEX, size = PHONE } = {}) {
      const page = await chrome.newPage({ ...size, headers: { 'Dev-Email': email }, apart: true });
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
