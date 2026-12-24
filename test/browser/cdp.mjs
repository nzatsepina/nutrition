// Drives an installed Chrome through the DevTools protocol, and starts the development program, with
// nothing but Node itself.
import { spawn, spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createInterface } from 'node:readline';

const WAIT = 15000;
// A cold machine can take a while to start Chrome for the first time.
const START_WAIT = 60000;

export function findChrome() {
  if (process.env.CHROME) return process.env.CHROME;
  for (const path of [
    '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
    '/Applications/Chromium.app/Contents/MacOS/Chromium',
  ]) {
    if (existsSync(path)) return path;
  }
  for (const name of ['google-chrome', 'google-chrome-stable', 'chromium', 'chromium-browser']) {
    const found = spawnSync('sh', ['-c', `command -v ${name}`], { encoding: 'utf8' });
    if (found.status === 0) return found.stdout.trim();
  }
  return '';
}

// lineMatching reads a stream line by line until one matches, and gives the match.
function lineMatching(stream, pattern, what) {
  return new Promise((resolve, reject) => {
    const lines = createInterface({ input: stream });
    const timer = setTimeout(() => reject(new Error(`no ${what} within ${START_WAIT / 1000} seconds`)), START_WAIT);
    lines.on('line', (line) => {
      const m = line.match(pattern);
      if (m) {
        clearTimeout(timer);
        resolve(m);
      }
    });
    lines.on('close', () => reject(new Error(`ended before giving ${what}`)));
  });
}

export async function launchChrome(path) {
  const profile = mkdtempSync(join(tmpdir(), 'nutrition-chrome-'));
  const chrome = spawn(
    path,
    [
      '--headless=new',
      '--remote-debugging-port=0',
      `--user-data-dir=${profile}`,
      '--no-first-run',
      '--no-default-browser-check',
      '--disable-gpu',
      '--disable-extensions',
      '--hide-scrollbars',
      'about:blank',
    ],
    { stdio: ['ignore', 'ignore', 'pipe'] },
  );
  const [, address] = await lineMatching(chrome.stderr, /DevTools listening on (ws:\/\/\S+)/, 'DevTools address');
  const browser = await Browser.connect(address);
  browser.close = async () => {
    const ended = new Promise((resolve) => chrome.once('close', resolve));
    // Asked to close, Chrome ends its helpers first; killed, it leaves them writing to the profile.
    browser.send('Browser.close').catch(() => {});
    const timer = setTimeout(() => chrome.kill('SIGKILL'), 5000);
    await ended;
    clearTimeout(timer);
    rmSync(profile, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  };
  return browser;
}

class Browser {
  static connect(address) {
    return new Promise((resolve, reject) => {
      const socket = new WebSocket(address);
      socket.onopen = () => resolve(new Browser(socket));
      socket.onerror = () => reject(new Error('cannot reach Chrome'));
    });
  }

  constructor(socket) {
    this.socket = socket;
    this.next = 1;
    this.waiting = new Map();
    this.listeners = new Set();
    socket.onmessage = ({ data }) => {
      const message = JSON.parse(data);
      if (message.id) {
        const w = this.waiting.get(message.id);
        this.waiting.delete(message.id);
        if (message.error) w.reject(new Error(`${w.method}: ${message.error.message}`));
        else w.resolve(message.result);
      } else {
        for (const listen of this.listeners) listen(message);
      }
    };
  }

  send(method, params = {}, sessionId) {
    const id = this.next++;
    this.socket.send(JSON.stringify({ id, method, params, sessionId }));
    return new Promise((resolve, reject) => this.waiting.set(id, { resolve, reject, method }));
  }

  // A page of its own context has its own storage and connections, and in its own window it is
  // drawn like any page somebody is looking at.
  async newPage({ width, height, dark, headers, apart }) {
    const context = apart ? await this.send('Target.createBrowserContext') : {};
    const { targetId } = await this.send('Target.createTarget', { url: 'about:blank', newWindow: !!apart, ...context });
    const { sessionId } = await this.send('Target.attachToTarget', { targetId, flatten: true });
    const page = new Page(this, sessionId, targetId);
    page.context = context.browserContextId;
    await Promise.all(['Page.enable', 'Runtime.enable', 'Log.enable', 'Network.enable'].map((m) => page.send(m)));
    await page.send('Emulation.setDeviceMetricsOverride', {
      width,
      height,
      deviceScaleFactor: 1,
      mobile: width < 600,
    });
    if (width < 600) await page.send('Emulation.setTouchEmulationEnabled', { enabled: true });
    await page.send('Emulation.setEmulatedMedia', {
      features: [{ name: 'prefers-color-scheme', value: dark ? 'dark' : 'light' }],
    });
    if (headers) await page.send('Network.setExtraHTTPHeaders', { headers });
    return page;
  }
}

class Page {
  constructor(browser, sessionId, targetId) {
    this.browser = browser;
    this.sessionId = sessionId;
    this.targetId = targetId;
    this.errors = [];
    this.loads = 0;
    this.inFlight = new Set();
    this.lastNetwork = Date.now();
    browser.listeners.add((m) => {
      if (m.sessionId !== sessionId) return;
      if (m.method === 'Runtime.exceptionThrown') {
        const d = m.params.exceptionDetails;
        this.errors.push(`uncaught: ${d.exception?.description || d.text}`);
      } else if (m.method === 'Runtime.consoleAPICalled' && m.params.type === 'error') {
        this.errors.push(`console: ${m.params.args.map((a) => a.value ?? a.description).join(' ')}`);
      } else if (m.method === 'Log.entryAdded' && m.params.entry.level === 'error') {
        this.errors.push(`log: ${m.params.entry.text} ${m.params.entry.url || ''}`);
      } else if (m.method === 'Page.javascriptDialogOpening') {
        // Left open, as the warning about leaving unsaved work would be, it holds up the whole run.
        this.errors.push(`dialog: ${m.params.type} ${m.params.message}`);
        this.send('Page.handleJavaScriptDialog', { accept: true }).catch(() => {});
      } else if (m.method === 'Page.loadEventFired') {
        this.loads++;
      // The stream of live updates stays open for as long as the page does.
      } else if (m.method === 'Network.requestWillBeSent' && m.params.type !== 'EventSource') {
        this.inFlight.add(m.params.requestId);
        this.lastNetwork = Date.now();
      } else if (m.method === 'Network.loadingFinished' || m.method === 'Network.loadingFailed') {
        this.inFlight.delete(m.params.requestId);
        this.lastNetwork = Date.now();
      }
    });
  }

  send(method, params) {
    return this.browser.send(method, params, this.sessionId);
  }

  async open(address) {
    const before = this.loads;
    await this.send('Page.navigate', { url: address });
    await this.until(() => this.loads > before, `${address} to load`);
  }

  // run evaluates an expression in the page, awaiting a promise it gives.
  async run(expression) {
    const { result, exceptionDetails } = await this.send('Runtime.evaluate', {
      expression,
      awaitPromise: true,
      returnByValue: true,
      userGesture: true,
    });
    if (exceptionDetails) throw new Error(`${expression}: ${exceptionDetails.exception?.description || exceptionDetails.text}`);
    return result.value;
  }

  // until waits for a check, a function or an expression in the page, to come true.
  async until(check, what, wait = WAIT) {
    const end = Date.now() + wait;
    for (;;) {
      const ok = typeof check === 'function' ? check() : await this.run(check).catch(() => false);
      if (ok) return ok;
      if (Date.now() > end) throw new Error(`waited in vain for ${what || check}`);
      await new Promise((r) => setTimeout(r, 50));
    }
  }

  // settled waits until the page has asked for nothing for half a second.
  settled() {
    return this.until(() => this.inFlight.size === 0 && Date.now() - this.lastNetwork > 500, 'the page to stop asking');
  }

  // shot saves a picture of the window as a PNG.
  async shot(path) {
    const { data } = await this.send('Page.captureScreenshot', { format: 'png' });
    writeFileSync(path, Buffer.from(data, 'base64'));
  }

  // press puts the mouse down and lets go at a point of the window, as a person does.
  async press({ x, y }) {
    const button = { x, y, button: 'left', clickCount: 1 };
    await this.send('Input.dispatchMouseEvent', { type: 'mousePressed', ...button });
    await this.send('Input.dispatchMouseEvent', { type: 'mouseReleased', ...button });
  }

  // key presses one key, as on a keyboard.
  async key(key) {
    const [windowsVirtualKeyCode, text] = { Tab: [9], Enter: [13, '\r'], Escape: [27], ' ': [32, ' '] }[key];
    const about = { key, windowsVirtualKeyCode };
    await this.send('Input.dispatchKeyEvent', { type: 'keyDown', ...about, text });
    await this.send('Input.dispatchKeyEvent', { type: 'keyUp', ...about });
  }

  // type replaces what the field that has focus holds.
  async type(text) {
    await this.run('document.activeElement.select()');
    await this.send('Input.insertText', { text });
  }

  async close() {
    await this.browser.send('Target.closeTarget', { targetId: this.targetId });
    if (this.context) await this.browser.send('Target.disposeBrowserContext', { browserContextId: this.context });
  }
}

// startDev runs the development program and gives the address it opens.
export async function startDev(binary, root, args = ['-port', '0']) {
  const dev = spawn(binary, args, { cwd: root, stdio: ['ignore', 'pipe', 'inherit'] });
  const ended = new Promise((resolve) => dev.once('exit', resolve));
  const [address] = await lineMatching(dev.stdout, /http:\/\/127\.0\.0\.1:\d+/, 'the address').catch((err) => {
    dev.kill('SIGKILL');
    throw err;
  });
  return {
    address,
    stop: () => {
      dev.kill('SIGINT');
      return ended;
    },
  };
}
