#!/usr/bin/env node
// Measures how smoothly every page, sheet and menu opens and closes, in Chrome. Run it by hand:
//
//   node test/smoothness/run.mjs [--url http://127.0.0.1:8080/] [--size 2560x1440] [--scale 1.5]
//                                [--cycles 3] [--only shop,menu] [--headed]
//
// Without --url it serves the preview (preview/ and app/) itself. It exits 1 above a 100 ms gap between frames or under an
// average of 50 frames a second while something moves. Under WSL it drives the Windows Chrome.
import { execFileSync, spawn } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { createServer, request } from 'node:http';
import { loadavg, release, tmpdir } from 'node:os';
import { extname, join, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { findChrome } from '../browser/cdp.mjs';

const MAX_GAP = 100;
const MIN_FPS = 50;
const DEADLINE = 240000;
const WIN_CHROME = '/mnt/c/Program Files/Google/Chrome/Application/chrome.exe';
const POWERSHELL = '/mnt/c/Windows/System32/WindowsPowerShell/v1.0/powershell.exe';
const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.mjs': 'text/javascript', '.css': 'text/css', '.woff2': 'font/woff2', '.json': 'application/json', '.jpg': 'image/jpeg', '.png': 'image/png', '.svg': 'image/svg+xml' };

const { values: args } = parseArgs({
  options: {
    url: { type: 'string' },
    size: { type: 'string', default: '2560x1440' },
    scale: { type: 'string', default: '1.5' },
    cycles: { type: 'string', default: '3' },
    only: { type: 'string', default: '' },
    headed: { type: 'boolean', default: false },
  },
});
const size = /^(\d+)x(\d+)$/.exec(args.size);
const scale = Number(args.scale);
const cycles = Number(args.cycles);
if (!size || !(scale > 0) || !(cycles >= 2)) {
  console.error('--size is WIDTHxHEIGHT in screen pixels, --scale a number above 0, --cycles 2 or more');
  process.exit(2);
}

const here = fileURLToPath(new URL('.', import.meta.url));
const root = resolve(here, '../..');
const preview = existsSync(join(root, 'preview/index.html')) ? '/preview/index.html' : '/app/index.html';
const probe = readFileSync(join(here, 'probe.js'));
const inject = (html) => html.replace('</head>', '<script src="/__probe.js" defer></script></head>');

const results = [];
let finish;
const finished = new Promise((ok) => { finish = ok; });

// The probe has to come from the page's own origin, so a page given by --url is passed through here.
function pass(req, res, target) {
  const headers = { ...req.headers, host: target.host };
  delete headers['accept-encoding'];
  const path = target.pathname.replace(/\/$/, '') + req.url;
  const out = request({ host: target.hostname, port: target.port, path, method: req.method, headers }, (from) => {
    if (!String(from.headers['content-type']).startsWith('text/html')) {
      res.writeHead(from.statusCode, from.headers);
      from.pipe(res);
      return;
    }
    const chunks = [];
    from.on('data', (c) => chunks.push(c));
    from.on('end', () => {
      const body = inject(Buffer.concat(chunks).toString());
      res.writeHead(from.statusCode, { ...from.headers, 'content-length': Buffer.byteLength(body) });
      res.end(body);
    });
  });
  out.on('error', (err) => { res.writeHead(502); res.end(err.message); });
  req.pipe(out);
}

function serveFile(req, res) {
  const { pathname, search } = new URL(req.url, 'http://x');
  if (pathname === '/') { res.writeHead(302, { location: preview + search }); res.end(); return; }
  const file = resolve(root, `.${decodeURIComponent(pathname)}`);
  const served = ['app', 'preview'].some((dir) => file.startsWith(join(root, dir) + sep));
  if (!served || !existsSync(file)) { res.writeHead(404); res.end(); return; }
  let body = readFileSync(file);
  if (extname(file) === '.html') body = inject(body.toString());
  res.writeHead(200, { 'content-type': TYPES[extname(file)] || 'application/octet-stream', 'cache-control': 'no-store' });
  res.end(body);
}

const server = createServer((req, res) => {
  if (req.url === '/__probe.js') {
    res.writeHead(200, { 'content-type': 'text/javascript' });
    res.end(probe);
  } else if (req.url === '/__result') {
    let body = '';
    req.on('data', (c) => { body += c; });
    req.on('end', () => {
      const result = JSON.parse(body);
      if (result.done) finish(result);
      else {
        results.push(result);
        process.stderr.write(`measured ${result.name}\n`);
      }
      res.end();
    });
  } else if (args.url) pass(req, res, new URL(args.url));
  else serveFile(req, res);
});

const nap = (ms) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);

// Calls into Windows from WSL fail now and then, so each is tried again, a little later each time.
function powershell(command) {
  for (let attempt = 1; ; attempt++) {
    try {
      return execFileSync(POWERSHELL, ['-NoProfile', '-Command', command], { encoding: 'utf8', cwd: '/mnt/c', timeout: 20000, stdio: ['ignore', 'pipe', 'ignore'] }).trim();
    } catch (err) {
      if (attempt === 4) throw err;
      nap(attempt * 1000);
    }
  }
}

// Starts a Chrome with a profile folder of its own, and gives the way to close that one and no other.
function launch(address) {
  const windows = !process.env.CHROME && /microsoft/i.test(release()) && existsSync(WIN_CHROME);
  const path = windows ? WIN_CHROME : findChrome();
  if (!path) throw new Error('no Chrome found; set CHROME to its path');
  const id = `nutrition-smooth-${process.pid}-${Date.now()}`;
  const profile = windows ? `${powershell('$env:TEMP')}\\${id}` : mkdtempSync(join(tmpdir(), `${id}-`));
  const chrome = spawn(path, [
    ...(args.headed ? [] : ['--headless=new']),
    `--user-data-dir=${profile}`,
    '--no-first-run', '--no-default-browser-check', '--disable-extensions',
    // Without these a fresh profile grows while it runs, and takes half a minute to remove.
    '--disable-component-update', '--disable-background-networking', '--disable-sync',
    '--disable-background-timer-throttling', '--disable-renderer-backgrounding',
    `--window-size=${Math.round(size[1] / scale)},${Math.round(size[2] / scale)}`,
    `--force-device-scale-factor=${scale}`,
    address,
  ], { stdio: 'ignore', detached: !windows, ...(windows && { cwd: '/mnt/c' }) });
  chrome.on('error', (err) => { console.error(err.message); finish(null); });

  if (!windows) {
    return async () => {
      const ended = chrome.exitCode === null && chrome.signalCode === null ? new Promise((ok) => chrome.once('exit', ok)) : null;
      try { process.kill(-chrome.pid, 'SIGKILL'); } catch { /* already gone */ }
      await ended;
      rmSync(profile, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
    };
  }
  const mine = `@(Get-CimInstance Win32_Process -Filter "Name='chrome.exe'" | Where-Object { $_.CommandLine -like '*${id}*' })`;
  return async () => {
    // The relay through which WSL started Chrome does not always end by itself.
    chrome.kill('SIGKILL');
    chrome.unref();
    for (let attempt = 0; attempt < 5; attempt++) {
      try {
        powershell(`${mine} | ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }; Start-Sleep -Seconds 1; Remove-Item -Recurse -Force "${profile}" -ErrorAction SilentlyContinue`);
        if (powershell(`${mine}.Count; Test-Path "${profile}"`).split(/\s+/).join() === '0,False') {
          console.log('Chrome closed, its profile removed');
          return;
        }
      } catch {
        nap(3000);
      }
    }
    throw new Error(`Chrome may still be running, or its profile folder left: ${profile}`);
  };
}

const mean = (a) => a.reduce((n, x) => n + x, 0) / a.length;
const task = (ms) => (ms ? `${ms.toFixed(0)}` : '<50');
const cell = (runs, still) => {
  const fps = mean(runs.map((r) => r.fps));
  const gap = Math.max(...runs.map((r) => r.gap));
  const bad = (!still && fps < MIN_FPS) || gap > MAX_GAP;
  return { bad, text: `${fps.toFixed(0).padStart(3)} fps ${gap.toFixed(0).padStart(4)} ms ${task(Math.max(...runs.map((r) => r.task))).padStart(4)}${bad ? ' !' : '  '}` };
};

let close = null;
let deadline;
let failed = false;
const stop = async () => {
  const done = close;
  close = null;
  server.closeAllConnections();
  server.close();
  await done?.();
};
for (const signal of ['SIGINT', 'SIGTERM']) process.once(signal, () => stop().finally(() => process.exit(130)));

try {
  await new Promise((ok) => server.listen(0, '127.0.0.1', ok));
  const started = Date.now();
  const load = loadavg()[0].toFixed(1);
  close = launch(`http://localhost:${server.address().port}/?__t=0&__cycles=${cycles}&__only=${encodeURIComponent(args.only)}`);
  const end = await Promise.race([finished, new Promise((ok) => { deadline = setTimeout(ok, DEADLINE, null); })]);
  if (!end) throw new Error(`the page did not finish within ${DEADLINE / 1000} seconds`);

  console.log(`window ${end.width}x${end.height} at scale ${end.scale}, ${end.software ? 'SOFTWARE drawing, ' : ''}load ${load} -> ${loadavg()[0].toFixed(1)}`);
  console.log('per cell: average frames a second while moving, worst gap between frames, longest main-thread task (ms)\n');
  console.log(`${''.padEnd(16)}${['first open', 'later opens', 'first close', 'later closes'].map((t) => t.padEnd(26)).join('')}`);
  for (const r of results) {
    if (r.error) {
      failed = true;
      console.log(`${r.name.padEnd(16)}FAILED: ${r.error}`);
      continue;
    }
    const cells = [r.open.slice(0, 1), r.open.slice(1), r.close.slice(0, 1), r.close.slice(1)].map((runs) => cell(runs, r.still));
    failed ||= cells.some((c) => c.bad);
    console.log(`${r.name.padEnd(16)}${cells.map((c) => c.text.padEnd(26)).join('')}`);
  }
  if (!results.length) failed = true;
  console.log(`\n${failed ? 'FAIL' : 'PASS'} (no gap over ${MAX_GAP} ms, at least ${MIN_FPS} fps), ${((Date.now() - started) / 1000).toFixed(0)} s`);
} catch (err) {
  failed = true;
  console.error(err.message);
} finally {
  clearTimeout(deadline);
  try {
    await stop();
  } catch (err) {
    failed = true;
    console.error(err.message);
  }
}
process.exitCode = failed ? 1 : 0;
