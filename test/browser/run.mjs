// Opens every screen of the preview in a headless Chrome, at a phone's size and a computer's, light
// and dark, and fails on any error the page reports. Then uses the app itself, saving real data, as
// people do. Usage: node test/browser/run.mjs
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { MONDAY, TODAY } from '../../preview/data.js';
import { runScenarios } from './app.mjs';
import { findChrome, launchChrome, startDev } from './cdp.mjs';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '../..');

const inDays = (date, n) => new Date(Date.parse(date) + n * 864e5).toISOString().slice(0, 10);

// Each address, and words that must be on the screen it opens.
const SCREENS = [
  ['', 'Week so far'], ['#empty', 'Plan the week'], ['#offline', 'Offline'], ['#error', 'Try again'],
  [`#day/${inDays(MONDAY, 4)}`, 'Friday'], [`#day/${inDays(MONDAY, 7)}`, 'Plan the week'],
  [`#day/${TODAY}`, 'still planned'], [`#day/${inDays(TODAY, -1)}`, 'Rough estimate'], [`#day/${inDays(TODAY, -2)}`, 'Tick all'],
  ['#dish/oats', 'Oat porridge'], [`#vitamins/${TODAY}`, 'Vitamins and minerals'],
  ['#dishes', 'Estimated'], ['#dishes?state=empty', 'No dishes'], ['#dish-new', 'Add a dish'],
  ['#dish-edit/oats', 'Edit dish'], ['#dish-day/oats', 'Add to the week'], ['#goals?state=nogoals', 'Daily targets'],
  ['#shop', 'Shopping'], ['#kitchen', 'Use soon'], ['#add', 'Add an item'], ['#menu', 'Your profile'],
  ['#profile', 'Email address'], ['#zone', 'Time zone'], ['#goals', 'Daily targets'],
  ['#supplement', 'Add a supplement'], ['#household', 'Household'], ['#settings', 'Appearance'],
];
const SIZES = [{ width: 390, height: 844 }, { width: 1280, height: 800 }];

const chromePath = findChrome();
if (!chromePath) {
  if (process.env.CI) throw new Error('no Chrome');
  console.log('skipped: no Chrome is installed');
  process.exit(0);
}

const folder = mkdtempSync(join(tmpdir(), 'nutrition-browser-'));
const binary = join(folder, 'dev');
const built = spawnSync('go', ['build', '-o', binary, './cmd/dev'], { cwd: root, stdio: 'inherit' });
if (built.status !== 0) process.exit(1);

const dev = await startDev(binary, root);
const chrome = await launchChrome(chromePath);
const problems = [];
let opened = 0;

async function look(page, address, words) {
  const found = [];
  try {
    await page.open(address);
    await page.until("document.documentElement.dataset.mounted === 'true'", 'the page to start');
    await page.until(`document.body.innerText.includes(${JSON.stringify(words)})`, `"${words}"`);
    if (await page.run('document.documentElement.scrollWidth > innerWidth')) found.push('wider than the screen');
  } catch (err) {
    found.push(err.message);
  }
  return [...found, ...page.errors.splice(0)];
}

async function check(size, dark) {
  const page = await chrome.newPage({ ...size, dark });
  for (const [i, [hash, words]] of SCREENS.entries()) {
    let found = [];
    for (let attempt = 0; attempt < 4; attempt++) {
      // The query makes each address a fresh load instead of a move within the page.
      found = await look(page, `${dev.address}/?${i}-${attempt}${hash}`, words);
      // Chrome drops a load when the machine's network interfaces change, which is no fault of the page.
      if (!found.some((f) => f.includes('ERR_NETWORK_CHANGED'))) break;
    }
    problems.push(...found.map((f) => `${hash || 'home'}, ${size.width} wide, ${dark ? 'dark' : 'light'}: ${f}`));
    opened++;
  }
  await page.close();
}

let passed = 0;
try {
  await Promise.all(SIZES.flatMap((size) => [false, true].map((dark) => check(size, dark))));
  console.log(`${opened} screens of the preview opened`);
  const scenarios = await runScenarios({ chrome, binary, root, folder });
  problems.push(...scenarios.problems);
  passed = scenarios.passed;
} finally {
  await chrome.close();
  await dev.stop();
  rmSync(folder, { recursive: true, force: true });
}
if (problems.length) {
  console.error(problems.join('\n'));
  process.exit(1);
}
console.log(`${opened} screens and ${passed} scenarios without an error`);
