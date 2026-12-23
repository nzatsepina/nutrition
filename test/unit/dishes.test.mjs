import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { afterEach, beforeEach, test } from 'node:test';

// A small stand-in for the document: the tree, classes, attributes, events and simple selectors.
class Node {
  constructor() { this.childNodes = []; this.parent = null; this.detached = 0; }
  get children() { return this.childNodes.filter((k) => k instanceof El); }
  get firstChild() { return this.childNodes[0] ?? null; }
  get lastChild() { return this.childNodes.at(-1) ?? null; }
  get firstElementChild() { return this.children[0] ?? null; }
  after(node) { this.parent.insertBefore(node, this.parent.childNodes[this.parent.childNodes.indexOf(this) + 1] ?? null); }
  get isConnected() { return this === document.body || !!this.parent?.isConnected; }
  get textContent() { return this.childNodes.map((k) => k.textContent).join(''); }
  set textContent(text) { this.replaceChildren(new Text(text)); }
  contains(other) { return other === this || this.childNodes.some((k) => k.contains(other)); }
  remove() {
    if (!this.parent) return;
    writes++;
    this.detached++;
    if (this.contains(document.activeElement)) document.activeElement = document.body;
    this.parent.childNodes.splice(this.parent.childNodes.indexOf(this), 1);
    this.parent = null;
  }
  insertBefore(node, ref) {
    node.remove();
    writes++;
    node.parent = this;
    this.childNodes.splice(ref ? this.childNodes.indexOf(ref) : this.childNodes.length, 0, node);
  }
  append(...kids) { for (const k of kids) this.insertBefore(k instanceof Node ? k : new Text(k), null); }
  replaceChildren(...kids) { for (const k of [...this.childNodes]) k.remove(); this.append(...kids); }
}
class Text extends Node {
  constructor(text) { super(); this.text = String(text); }
  get textContent() { return this.text; }
}
class El extends Node {
  constructor(tag) {
    super();
    Object.assign(this, { tag, attrs: {}, dataset: {}, listeners: {}, names: new Set(), value: '', hidden: false, disabled: false });
    this.style = { setProperty() {} };
    this.classList = {
      add: (...n) => n.forEach((x) => this.names.add(x)),
      remove: (...n) => n.forEach((x) => this.names.delete(x)),
      contains: (n) => this.names.has(n),
      toggle: (n, on = !this.names.has(n)) => (on ? this.names.add(n) : this.names.delete(n)),
    };
  }
  set innerHTML(_) {}
  setAttribute(k, v) { writes++; this.attrs[k] = String(v); }
  getAttribute(k) { return this.attrs[k] ?? null; }
  addEventListener(type, fn) { (this.listeners[type] ??= []).push(fn); }
  click() { if (!this.disabled) for (const fn of this.listeners.click ?? []) fn({ target: this }); }
  type(value) { this.value = value; for (const fn of this.listeners.input ?? []) fn({ target: this }); }
  focus() { if (this.isConnected) document.activeElement = this; }
  getBoundingClientRect() { return { top: 0, right: 0, bottom: 0, left: 0 }; }
  matches(selector) {
    return selector.match(/^[a-z0-9]+|\.[\w-]+|\[[^\]]+\]/g).every((part) => {
      if (part[0] === '.') return this.names.has(part.slice(1));
      if (part[0] !== '[') return this.tag === part;
      const [, key, value] = /^\[([\w-]+)(?:="(.*)")?\]$/.exec(part);
      const held = key.startsWith('data-') ? this.dataset[key.slice(5)] : this.attrs[key];
      return value === undefined ? held !== undefined : held === value;
    });
  }
  closest(selector) { return this.matches(selector) ? this : this.parent?.closest?.(selector) ?? null; }
  querySelectorAll(selector) {
    const parts = selector.match(/(\[[^\]]*\]|[^\s[])+/g);
    const found = [];
    const walk = (node) => {
      for (const k of node.children) {
        let at = k;
        let i = parts.length - 1;
        if (k.matches(parts[i])) {
          for (i--; i >= 0 && (at = at.parent); ) if (at.matches?.(parts[i])) i--;
          if (i < 0) found.push(k);
        }
        walk(k);
      }
    };
    walk(this);
    return found;
  }
  querySelector(selector) { return this.querySelectorAll(selector)[0] ?? null; }
}

let writes = 0; // how often the tree or an attribute was written
const byId = {};
const body = new El('body');
globalThis.Node = Node;
globalThis.document = {
  body,
  activeElement: body,
  documentElement: new El('html'),
  createElement: (tag) => new El(tag),
  createTextNode: (text) => new Text(text),
  getElementById: (id) => {
    if (!byId[id]) body.append((byId[id] = new El('div')));
    return byId[id];
  },
};
body.addEventListener = () => {};
globalThis.document.addEventListener = () => {};
globalThis.window = new EventTarget();
globalThis.addEventListener = () => {};
globalThis.location = { pathname: '/', search: '', hash: '' };
const write = (state, title, url) => { location.hash = url?.includes('#') ? url.slice(url.indexOf('#')) : ''; };
globalThis.history = { pushState: write, replaceState: write, back() {} };
globalThis.requestAnimationFrame = () => 0;

const store = await import('../../app/js/store.js');
const kit = await import('../../app/js/kit.js');
const dishes = await import('../../app/js/dishes.js');
const dishPage = await import('../../app/js/dish.js');
const { draftOf, fieldsOf, changesOf, unnamedIngredient, placing, matching, reconcile } = dishes;
dishes.mount();
dishPage.mount({ store });
store.onNotice(({ message }) => kit.toast(message));

const dish = {
  id: 'd1', name: 'Lentil soup', oneLine: 'Warm', serves: null, cookMin: 35, kcal: 420.5, protein: 24, fibre: null, fat: 9, carb: 50,
  estimated: true, ingredients: [{ name: 'Red lentils', amount: '160 g' }], steps: ['Simmer.'],
};

test('a new dish needs only a name, and blank lines are not sent', () => {
  const draft = draftOf(null);
  draft.name = '  Beet   soup ';
  assert.deepEqual(fieldsOf(draft), {
    name: 'Beet soup', serves: 1, cookMin: null, kcal: null, protein: null, fibre: null, fat: null, carb: null, ingredients: [], steps: [],
  });
});

test('a form saved untouched changes nothing', () => {
  assert.deepEqual(changesOf(draftOf(dish), draftOf(dish)), {});
});

test('a rename sends the name alone, so the figures stay estimates', () => {
  const draft = draftOf(dish);
  draft.name = 'Red lentil soup';
  assert.deepEqual(changesOf(draftOf(dish), draft), { name: 'Red lentil soup' });
});

test('a figure that was cleared is sent as none, and one typed as a number', () => {
  const draft = draftOf(dish);
  draft.protein = '';
  draft.fibre = '7.5';
  assert.deepEqual(changesOf(draftOf(dish), draft), { protein: null, fibre: 7.5 });
});

test('an amount with no ingredient is pointed out', () => {
  const draft = draftOf(dish);
  draft.ingredients.push({ name: '', amount: '' }, { name: ' ', amount: '2' });
  assert.equal(unnamedIngredient(draft), 2);
  assert.equal(unnamedIngredient(draftOf(dish)), -1);
});

test('putting a dish on a meal says what it held, and undo names the put and what the dish suited', () => {
  const { put, undo } = placing('2026-03-04', 'main', 'new', 'old', ['other']);
  assert.deepEqual(put, { date: '2026-03-04', slot: 'main', dish: 'new', was: 'old' });
  assert.deepEqual(undo('c1'), { date: '2026-03-04', slot: 'main', dish: 'old', was: 'new', undo: { of: 'c1', suits: ['other'] } });
  const known = placing('2026-03-04', 'main', 'new', null, ['main']).undo('c2');
  assert.deepEqual([known.dish, known.undo], [null, { of: 'c2' }], 'a dish that already suits the meal is taught nothing to take back');
});

test('search ignores case and the spaces around it', () => {
  assert.deepEqual(matching([dish, { name: 'Plov' }], '  LENTIL '), [dish]);
});

test('a narrowed list moves no row that is already in place', () => {
  const moved = [];
  const parent = {
    children: [],
    insertBefore(node, before) {
      moved.push(node.name);
      node.remove();
      const at = before ? this.children.indexOf(before) : this.children.length;
      this.children.splice(at, 0, node);
    },
  };
  const [a, b, c] = ['a', 'b', 'c'].map((name) => ({ name, remove() { parent.children = parent.children.filter((n) => n !== this); } }));
  reconcile(parent, [a, b, c]);
  moved.length = 0;
  reconcile(parent, [a, c]);
  assert.deepEqual(moved, []);
  reconcile(parent, [a, b, c]);
  assert.deepEqual(moved, ['b']);
  assert.deepEqual(parent.children, [a, b, c]);
});

/* ---------- the screens ---------- */

const example = JSON.parse(readFileSync(new URL('../../internal/planner/testdata/snapshot.json', import.meta.url), 'utf8'));
const snapshot = (revision = example.revision, change) => {
  const s = { ...structuredClone(example), revision };
  change?.(s);
  return s;
};
const porridge = example.dishes[0];
const settle = () => new Promise((r) => setImmediate(r));
const button = (text, root) => root.querySelectorAll('button').find((b) => b.textContent === text);
const inputs = (label, root) => root.querySelectorAll(`input[aria-label="${label}"]`);
const said = () => document.body.querySelectorAll('.toast').map((t) => t.textContent);
const last = (selector) => document.body.querySelectorAll(selector).at(-1);

// A source the test answers by hand: every send waits until it is told what came back.
async function open(change) {
  const source = {
    sends: [],
    keeps: false,
    load: async () => snapshot(42, change),
    send: (command) => new Promise((resolve, reject) => source.sends.push({ command, resolve, reject })),
    listen: (revision, online) => { source.online = online; return () => {}; },
  };
  await store.start(source);
  return source;
}
const sent = (source) => source.sends.map(({ command: { type, args } }) => [type, args]);
const failure = (kind, extra) => Object.assign(new Error(kind), { kind }, extra);

beforeEach((t) => t.mock.timers.enable({ apis: ['setTimeout'] }));
afterEach(() => {
  for (let i = 0; i < 3; i++) kit.back();
  for (const el of document.body.querySelectorAll('.bsheet')) el.querySelector('[aria-label="Close"]').click();
  for (const el of [...document.body.querySelectorAll('.bsheet'), ...document.body.querySelectorAll('.toast'), ...document.body.querySelectorAll('.page')]) el.remove();
});

async function editing() {
  const source = await open();
  kit.open(`dish-edit/${porridge.id}`);
  return { source, form: last('.page') };
}

test('an edit sends only the fields that changed, each with what it held when the form opened', async () => {
  const { source, form } = await editing();
  inputs('Name', form)[0].type('Pear porridge');
  inputs('Amount', form)[1].type('500 ml');
  button('Save', form).click();
  const ingredients = porridge.ingredients.map((i) => (i.name === 'Milk' ? { ...i, amount: '500 ml' } : i));
  assert.deepEqual(sent(source), [['dish.update', {
    id: porridge.id, name: 'Pear porridge', ingredients, was: { name: porridge.name, ingredients: porridge.ingredients },
  }]]);
});

test('new figures typed over an estimate keep the mark while the dish has vitamins, which are still one', async () => {
  for (const vitamins of [{ iron: 2 }, {}]) {
    const source = await open((s) => { Object.assign(s.dishes[0], { estimated: true, vitamins }); });
    kit.open(`dish-edit/${porridge.id}`);
    const form = last('.page');
    inputs('Calories, kcal', form)[0].type('411');
    button('Save', form).click();
    assert.equal(sent(source)[0][1].kcal, 411);
    assert.equal(store.getState().snapshot.dishes[0].estimated, 'iron' in vitamins);
  }
});

test('a refused edit keeps what was typed, shows what the dish holds now and replaces that next', async () => {
  const { source, form } = await editing();
  const theirs = [...porridge.ingredients, { name: 'Honey', amount: '1 tsp' }];
  inputs('Amount', form)[1].type('500 ml');
  button('Save', form).click();
  source.sends[0].reject(failure('refused', { code: 'changed', snapshot: snapshot(43, (s) => { s.dishes[0].ingredients = theirs; s.dishes[0].cookMin = 20; }) }));
  await settle();
  assert.equal(inputs('Amount', form)[1].value, '500 ml');
  assert.match(form.textContent, /Honey 1 tsp/);
  button('Save', form).click();
  const { was, ...args } = source.sends[1].command.args;
  assert.deepEqual(Object.keys(args), ['id', 'ingredients'], 'a field left alone was sent');
  assert.deepEqual(was, { ingredients: theirs });
  assert.equal(args.ingredients[1].amount, '500 ml');
});

test('an edit kept to be sent again is not called saved', async () => {
  const { source, form } = await editing();
  inputs('Name', form)[0].type('Pear porridge');
  button('Save', form).click();
  source.sends[0].reject(failure('unreached'));
  await settle();
  await settle();
  assert.deepEqual(said().filter((t) => /saved/i.test(t)).map((t) => t.startsWith('Not saved')), [true]);
});

test('after the sign-in ran out, saving a dish asks for a reload', async () => {
  const { source, form } = await editing();
  store.setTaste(porridge.id, 'love');
  source.sends[0].reject(failure('expired'));
  await settle();
  for (const el of document.body.querySelectorAll('.toast')) el.remove();
  inputs('Name', form)[0].type('Pear porridge');
  button('Save', form).click();
  assert.deepEqual(said(), ['Reload the page to sign in again']);
});

test('adding to the week says what the meal held', async () => {
  const source = await open();
  kit.open(`dish-day/${porridge.id}`);
  button('Replace', last('.bsheet')).click();
  assert.deepEqual(sent(source), [['meal.put', { date: example.today, slot: 'main', dish: porridge.id, was: 'd-borscht' }]]);
});

const mainToday = () => store.dayOf(example.today).meals.find((m) => m.slot === 'main')?.dish;

test('Undo after Replace takes back the meal and what the dish was taught', async () => {
  const source = await open();
  kit.open(`dish-day/${porridge.id}`);
  button('Replace', last('.bsheet')).click();
  source.sends[0].resolve(snapshot(43));
  await settle();
  button('Undo', last('.toast')).click();
  const [type, args] = sent(source)[1];
  assert.equal(type, 'meal.put');
  assert.deepEqual(args, { date: example.today, slot: 'main', dish: 'd-borscht', was: porridge.id, undo: { of: source.sends[0].command.id, suits: porridge.suits } });
});

test('Replace can be undone while it is still waiting to be sent', async () => {
  const source = await open();
  kit.open(`dish-day/${porridge.id}`);
  button('Replace', last('.bsheet')).click();
  source.sends[0].reject(failure('offline'));
  await settle();
  assert.deepEqual(store.dishOf(porridge.id).suits, ['breakfast', 'main'], 'shown as the server will have it');
  button('Undo', last('.toast')).click();
  assert.equal(mainToday(), 'd-borscht');
  assert.deepEqual(store.dishOf(porridge.id).suits, porridge.suits);
  store.retry();
  source.sends.at(-1).resolve(snapshot(43));
  await settle();
  const undone = source.sends.at(-1).command;
  assert.equal(undone.args.undo.of, source.sends[0].command.id);
  assert.equal(undone.args.dish, 'd-borscht');
});

test('a figure typed key by key with a decimal comma is saved as typed', async () => {
  const { source, form } = await editing();
  const [protein] = inputs('Protein, g', form);
  for (const value of ['1', '12', '12,', '12,5']) protein.type(value);
  button('Save', form).click();
  assert.equal(sent(source)[0][1].protein, 12.5);
});

test('what is not a number is marked, and the dish is not saved with something else in its place', async () => {
  const { form } = await editing();
  const [protein] = inputs('Protein, g', form);
  for (const value of ['12x', '-3', '1,2,3', '1e3', '2000000']) {
    protein.type(value);
    assert.equal(protein.getAttribute('aria-invalid'), 'true', value);
    assert.equal(button('Save', form).disabled, true, value);
  }
  protein.type('');
  assert.equal(protein.getAttribute('aria-invalid'), 'false');
  assert.equal(button('Save', form).disabled, false);
});

test('the open vitamins sheet follows the meals and the supplements, and nothing else redraws it', async () => {
  await open();
  kit.open(`vitamins/${example.today}`);
  const sheet = last('.bsheet');
  const rows = () => sheet.querySelector('.vit-rows');
  const drawn = rows();
  const close = sheet.querySelector('[aria-label="Close"]');
  close.focus();
  store.setTaste(porridge.id, 'love');
  assert.equal(rows(), drawn);
  const before = sheet.textContent;
  store.send('meal.put', { date: example.today, slot: 'main', dish: null, was: 'd-borscht' });
  assert.equal(last('.bsheet'), sheet);
  assert.notEqual(sheet.textContent, before);
  assert.equal(document.activeElement, close);
  const [{ id, name }] = store.supplementsOf();
  assert.match(sheet.textContent, new RegExp(name));
  store.send('supplement.remove', { id });
  assert.doesNotMatch(sheet.textContent, new RegExp(name));
});

test('a dish and its vitamins sheet say they are loading or did not load, not that they are missing', async () => {
  for (const route of [`vitamins/${example.today}`, `dish/${porridge.id}`]) {
    let answer;
    const source = { keeps: false, listen: () => () => {}, load: () => new Promise((resolve, reject) => { answer = { resolve, reject }; }) };
    store.start(source);
    kit.open(route);
    const shown = () => last(route.startsWith('dish') ? '.page' : '.bsheet');
    const text = () => shown().textContent;
    const loading = () => !!shown().querySelector('[aria-busy="true"]');
    assert.ok(loading(), route);
    assert.doesNotMatch(text(), /not in the plan|not on the menu/, route);
    answer.reject(new Error('unreachable'));
    await settle();
    assert.match(text(), /did not load/, route);
    assert.doesNotMatch(text(), /not in the plan|not on the menu/, route);
    button('Try again', shown()).click();
    answer.resolve(snapshot(42));
    await settle();
    assert.ok(!loading(), route);
    assert.doesNotMatch(text(), /did not load/, route);
    assert.match(text(), route.startsWith('dish') ? new RegExp(porridge.name) : /Alex/, route);
  }
});

test('a taste mark is sent, and after the sign-in ran out asks for a reload', async () => {
  const source = await open();
  kit.open(`dish/${porridge.id}`);
  button('Love', last('.page')).click();
  assert.deepEqual(sent(source), [['taste.set', { dish: porridge.id, mark: 'love' }]]);
  source.sends[0].reject(failure('expired'));
  await settle();
  for (const el of document.body.querySelectorAll('.toast')) el.remove();
  button('Fine', last('.page')).click();
  assert.deepEqual(said(), ['Reload the page to sign in again']);
});

/* ---------- the taste bar ---------- */

const away = () => last('.page .taste').classList.contains('closed');
const chip = () => last('.page .taste-chip');
const marked = (revision, mark) => snapshot(revision, (s) => { s.taste = [{ dish: porridge.id, mark }]; });
async function answer(source, mark, revision = 43) {
  source.sends.at(-1).resolve(marked(revision, mark));
  await settle();
  await settle();
}
const pointer = (type) => window.dispatchEvent(new Event(type));

test('a saved choice takes the bar away after a moment, and the chip brings it back', async (t) => {
  const source = await open((s) => { s.taste = []; });
  kit.open(`dish/${porridge.id}`);
  assert.deepEqual([away(), chip().hidden], [false, true]);
  button('Fine', last('.page')).focus();
  button('Fine', last('.page')).click();
  t.mock.timers.tick(5000);
  assert.equal(away(), false, 'not yet saved');
  await answer(source, 'fine');
  assert.equal(away(), false, 'the choice stays in sight');
  t.mock.timers.tick(500);
  assert.deepEqual([away(), chip().hidden, chip().textContent], [true, false, 'Fine']);
  assert.equal(document.activeElement, chip());
  chip().click();
  assert.equal(away(), false);
  assert.equal(last('.page .mark.fine').getAttribute('aria-pressed'), 'true');
  chip().click();
  assert.equal(away(), true, 'closed again with nothing changed');
  assert.equal(source.sends.length, 1);
});

test('a marked dish opens with its chip and no bar, and a mark made elsewhere only changes the chip', async () => {
  const source = await open((s) => { s.taste = [{ dish: porridge.id, mark: 'love' }]; });
  let arrive;
  source.load = async () => arrive;
  kit.open(`dish/${porridge.id}`);
  assert.deepEqual([away(), chip().hidden, chip().textContent], [true, false, 'Love']);
  arrive = marked(43, 'never');
  await store.refresh();
  await settle();
  assert.deepEqual([away(), chip().textContent], [true, 'Never']);
});

test('a second choice before the bar has gone keeps it until that one is saved', async (t) => {
  const source = await open((s) => { s.taste = []; });
  kit.open(`dish/${porridge.id}`);
  button('Fine', last('.page')).click();
  await answer(source, 'fine');
  t.mock.timers.tick(400);
  button('Love', last('.page')).click();
  t.mock.timers.tick(5000);
  assert.equal(away(), false);
  await answer(source, 'love', 44);
  t.mock.timers.tick(500);
  assert.deepEqual([away(), chip().textContent], [true, 'Love']);
});

test('the bar does not go while something is held down', async (t) => {
  const source = await open((s) => { s.taste = []; });
  kit.open(`dish/${porridge.id}`);
  button('Never', last('.page')).click();
  await answer(source, 'never');
  pointer('pointerdown');
  t.mock.timers.tick(5000);
  assert.equal(away(), false);
  pointer('pointerup');
  t.mock.timers.tick(500);
  assert.equal(away(), true);
});

test('a choice that is not saved keeps the bar, which goes once it is', async (t) => {
  const source = await open((s) => { s.taste = []; });
  kit.open(`dish/${porridge.id}`);
  button('Love', last('.page')).click();
  source.sends[0].reject(new Error('unreachable'));
  await settle();
  t.mock.timers.tick(700);
  assert.equal(away(), false);
  button('Retry', last('.page')).click();
  await answer(source, 'love');
  t.mock.timers.tick(500);
  assert.equal(away(), true);
});

test('a refused choice keeps the bar', async (t) => {
  const source = await open((s) => { s.taste = []; });
  kit.open(`dish/${porridge.id}`);
  button('Love', last('.page')).click();
  source.sends[0].reject(failure('refused', { code: 'not-found', snapshot: snapshot(43, (s) => { s.taste = []; }) }));
  await settle();
  t.mock.timers.tick(5000);
  assert.equal(away(), false);
});

test('word of what is not saved goes in the page bar, above nothing that can be pressed', async () => {
  const source = await open();
  for (const route of [`dish/${porridge.id}`, 'dishes']) {
    kit.open(route);
    if (route !== 'dishes') last('.mark').click();
    if (route !== 'dishes') source.sends[0].reject(failure('unreachable'));
    await settle();
    const page = last('.page');
    const said = page.querySelector('.page-bar').textContent;
    assert.match(said, /[Nn]ot saved/, route);
    assert.doesNotMatch(page.querySelector('.page-body').textContent, /[Nn]ot saved/, route);
  }
});

test('losing the connection moves nothing on the dish page: the word goes in its bar', async () => {
  const source = await open();
  kit.open(`dish/${porridge.id}`);
  const page = last('.page');
  const [body, bar] = [page.querySelector('.page-body'), page.querySelector('.page-bar')];
  const before = body.textContent;
  source.online(false);
  await settle();
  assert.equal(body.textContent, before);
  assert.match(bar.textContent, /Offline/);
  assert.ok(!button('Retry', bar), 'there is nothing to send');
  source.online(true);
  await settle();
  assert.doesNotMatch(bar.textContent, /Offline/);
});

/* ---------- what was typed and is not saved ---------- */

const back = () => last('.page .back').click();
const page = () => last('.page');
const nameBox = () => inputs('Name', page())[0];
const addNew = () => { kit.open('dish-new'); return page(); };

test('a new dish left with no connection is still in the form, which says it is offline, until thrown away', async (t) => {
  const source = await open();
  addNew();
  source.online(false);
  nameBox().type('Beet soup');
  button('Save', page()).click();
  back();
  t.mock.timers.tick(1000);
  addNew();
  assert.equal(nameBox().value, 'Beet soup');
  assert.match(page().querySelector('.page-bar').textContent, /Offline/);
  button('Discard', page()).click();
  t.mock.timers.tick(1000);
  addNew();
  assert.equal(nameBox().value, '');
});

test('an edit left unsent is still in the edit form, beside what has changed elsewhere since', async (t) => {
  const { source } = await editing();
  nameBox().type('Oats');
  back();
  t.mock.timers.tick(1000);
  source.load = async () => snapshot(43, (s) => { s.dishes[0].cookMin = 99; });
  await store.refresh();
  kit.open(`dish-edit/${porridge.id}`);
  assert.equal(nameBox().value, 'Oats');
  assert.equal(inputs('Minutes to cook', page())[0].value, '99');
  button('Save', page()).click();
  assert.deepEqual(sent(source), [['dish.update', { id: porridge.id, name: 'Oats', was: { name: porridge.name } }]]);
});

// The server answers reads and fails every write, until the store stops sending.
async function giveUp(t, source) {
  for (let n = 0; n < 5; n++) {
    source.sends[n].reject(failure('failed'));
    await settle();
    await settle();
    t.mock.timers.tick(60000);
  }
  assert.equal(source.sends.length, 5);
  await settle();
}

test('a new dish the server gave up on comes back in the form, and can be saved again', async (t) => {
  const source = await open();
  kit.open('dishes');
  addNew();
  nameBox().type('Beet soup');
  button('Save', page()).click();
  await giveUp(t, source);
  const id = source.sends[0].command.args.id;
  assert.equal(nameBox().value, 'Beet soup');
  assert.match(page().querySelector('.page-bar').textContent, /Not saved/);
  back();
  t.mock.timers.tick(1000);
  const row = document.body.querySelectorAll('button.row').find((b) => /Beet soup/.test(b.textContent));
  assert.match(row.textContent, /Not saved/);
  kit.open(`dish-edit/${id}`);
  assert.equal(nameBox().value, 'Beet soup');
  button('Save', page()).click();
  assert.deepEqual([source.sends[5].command.type, source.sends[5].command.args.name, source.sends[5].command.args.id], ['dish.create', 'Beet soup', id]);
});

test('an edit the server gave up on comes back over the dish page, to be saved again', async (t) => {
  const source = await open();
  kit.open(`dish/${porridge.id}`);
  kit.open(`dish-edit/${porridge.id}`);
  nameBox().type('Oats');
  button('Save', page()).click();
  await giveUp(t, source);
  assert.equal(nameBox().value, 'Oats');
  button('Save', page()).click();
  assert.deepEqual(sent(source).at(-1), ['dish.update', { id: porridge.id, name: 'Oats', was: { name: porridge.name } }]);
});

test('the meal picker calls the small meal what the chosen day calls it', async () => {
  await open();
  kit.open(`dish-day/${porridge.id}`);
  const sheet = last('.bsheet');
  const picker = sheet.querySelectorAll('.seg')[1];
  const days = sheet.querySelectorAll('.seg')[0].querySelectorAll('button');
  const named = days.map((day) => {
    day.click();
    return [day.textContent, picker.querySelectorAll('button')[2].textContent];
  });
  assert.deepEqual(Object.fromEntries(named), { Mo: 'Midday', Tu: 'Midday', We: 'Midday', Th: 'Midday', Fr: 'Midday', Sa: 'Evening', Su: 'Evening' });
});

test('the dish page says how many portions the ingredients make, and nothing where that is unknown', async () => {
  for (const [serves, heading] of [[4, 'Ingredients4 portions'], [1, 'Ingredients1 portion'], [null, 'Ingredients']]) {
    await open((s) => { s.dishes[0].serves = serves; });
    kit.open(`dish/${porridge.id}`);
    assert.equal(last('.page').querySelectorAll('h2')[0].textContent, heading);
    kit.back();
    await settle();
  }
});

test('the page of a dish whose edit was given up on is marked, and the mark opens what was typed', async (t) => {
  const source = await open();
  kit.open(`dish/${porridge.id}`);
  kit.open(`dish-edit/${porridge.id}`);
  nameBox().type('Oats');
  button('Save', page()).click();
  await giveUp(t, source);
  back();
  t.mock.timers.tick(1000);
  await settle();
  const mark = () => page().querySelector('.page-bar button.ac-unsaved');
  assert.match(mark().textContent, /Not saved/);
  mark().click();
  assert.equal(location.hash, `#dish-edit/${porridge.id}`);
  kit.open(location.hash.slice(1));
  assert.equal(nameBox().value, 'Oats');
  button('Discard', page()).click();
  t.mock.timers.tick(1000);
  await settle();
  assert.equal(mark(), null);
});

test('Retry on a dish page says "Still not saved" only where the answer leaves it unsaved', async () => {
  const source = await open();
  kit.open(`dish/${porridge.id}`);
  button('Love', last('.page')).click();
  const press = async (answer) => {
    for (const el of document.body.querySelectorAll('.toast')) el.remove();
    button('Retry', last('.page')).click();
    answer(source.sends.at(-1));
    await settle();
    await settle();
    return said();
  };
  source.sends[0].reject(new Error('unreachable'));
  await settle();
  assert.deepEqual(await press((send) => send.reject(new Error('unreachable'))), ['Still not saved']);
  assert.deepEqual(await press((send) => send.resolve(snapshot(43, (s) => { s.taste = [{ dish: porridge.id, mark: 'love' }]; }))), []);
});
