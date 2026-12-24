// The account pages on the real store, a source answered by hand and a small stand-in for the
// document. How they look, and how a real browser lays focus and blur, is not shown here.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { registerHooks } from 'node:module';
import { test } from 'node:test';

// Each test gets a kit, a store and pages of its own.
let world = 0;
registerHooks({
  resolve(specifier, context, next) {
    const found = next(specifier, context);
    if (!/\/app\/js\/(kit|store|account)\.js$/.test(found.url)) return found;
    return { ...found, url: `${found.url}?${world}` };
  },
});

let changes = 0; // how often anything on the page was written

class Node {}
class Text extends Node {
  constructor(text) { super(); this.textContent = text; }
}
class El extends Node {
  constructor(tag) {
    super();
    Object.assign(this, { tag, childNodes: [], parent: null, root: false, attrs: {}, listeners: {}, dataset: {}, files: [], _value: '' });
    const names = new Set();
    this.classList = {
      add: (...n) => n.forEach((x) => names.add(x)),
      remove: (...n) => n.forEach((x) => names.delete(x)),
      contains: (n) => names.has(n),
      toggle: (n, on = !names.has(n)) => (on ? names.add(n) : names.delete(n)),
    };
    this.style = { setProperty() {} };
  }
  get value() {
    if (this.tag === 'select' && this._value === '') return this.childNodes.find((o) => 'selected' in o.attrs)?.value ?? '';
    return this._value;
  }
  set value(v) { changes++; this._value = String(v); }
  get textContent() { return this.childNodes.map((k) => k.textContent).join(''); }
  set textContent(v) { changes++; this.childNodes = [new Text(String(v))]; }
  append(...kids) { changes++; for (const k of kids) { k.parent = this; this.childNodes.push(k); } }
  replaceChildren(...kids) { for (const k of this.childNodes) k.parent = null; this.childNodes = []; this.append(...kids); }
  replaceWith(other) {
    changes++;
    const at = this.parent.childNodes;
    at[at.indexOf(this)] = other;
    other.parent = this.parent;
    this.parent = null;
  }
  get parentNode() { return this.parent; }
  get localName() { return this.tag; }
  querySelectorAll(tag) { return all(this).filter((el) => el.tag === tag); }
  remove() { if (this.parent) this.parent.childNodes = this.parent.childNodes.filter((k) => k !== this); this.parent = null; }
  get firstChild() { return this.childNodes[0] ?? null; }
  get isConnected() { return this.root || !!this.parent?.isConnected; }
  contains(other) { return other === this || this.childNodes.some((k) => k.contains?.(other)); }
  setAttribute(k, v) { changes++; this.attrs[k] = String(v); if (k === 'hidden') this.hidden = true; }
  addEventListener(type, fn) { (this.listeners[type] ??= []).push(fn); }
  getBoundingClientRect() { return { top: 0, right: 0, bottom: 0, left: 0 }; }
  focus() { document.activeElement = this; }
  blur() { document.activeElement = document.body; this.fire('blur'); }
  fire(type) { for (const fn of this.listeners[type] ?? []) fn({ target: this }); }
  getContext() { return { drawImage() {} }; }
  toBlob(done, type) { done({ type, width: this.width, height: this.height }); }
}

const all = (el) => (el instanceof El ? [el, ...el.childNodes.flatMap(all)] : []);
const shown = (el) => (el.hidden ? '' : el instanceof El ? el.childNodes.map(shown).join(' ') : el.textContent).replace(/\s+/g, ' ').trim();

const example = JSON.parse(readFileSync(new URL('../../internal/planner/testdata/snapshot.json', import.meta.url), 'utf8'));
const snapshot = (change, revision = example.revision) => {
  const s = { ...structuredClone(example), revision };
  change?.(s);
  return s;
};
const newcomer = (s) => {
  s.me.body = null;
  s.me.overrides = { kcal: null, protein: null, fibre: null };
  s.people[0].targets = { kcal: null, protein: null, fibre: null };
};

const settle = () => new Promise((r) => setImmediate(r));
const failure = (kind, more) => Object.assign(new Error(kind), { kind, ...more });

// A page open at this route, on the household as `change` leaves it.
async function open(t, route, change, { storage = {}, first = true } = {}) {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  world++;
  const byId = {};
  const body = Object.assign(new El('body'), { root: true });
  Object.assign(globalThis, {
    Node,
    window: new EventTarget(),
    location: { pathname: '/', search: '', hash: route },
    history: { pushState() {}, replaceState() {}, back() {} },
    requestAnimationFrame() {},
    addEventListener() {},
    localStorage: { getItem: (k) => storage[k] ?? null, setItem: (k, v) => { storage[k] = v; }, removeItem: (k) => { delete storage[k]; } },
    createImageBitmap: async (file) => {
      if (!file.width) throw new Error('not a picture');
      return { width: file.width, height: file.height, close() {} };
    },
    document: {
      body,
      activeElement: body,
      addEventListener() {},
      documentElement: new El('html'),
      createElement: (tag) => new El(tag),
      createTextNode: (text) => new Text(text),
      getElementById: (id) => {
        if (!byId[id]) body.append((byId[id] = new El('div')));
        return byId[id];
      },
    },
  });
  const store = await import('../../app/js/store.js');
  const kit = await import('../../app/js/kit.js');
  const account = await import('../../app/js/account.js');

  const source = {
    loads: [], sends: [], uploads: [],
    load: () => new Promise((resolve, reject) => source.loads.push(Object.assign(resolve, { reject }))),
    send: (command) => new Promise((resolve, reject) => source.sends.push({ command, resolve, reject })),
    upload: (file) => new Promise((resolve, reject) => source.uploads.push({ file, resolve, reject })),
    listen: (revision, online) => { Object.assign(source, { revision, online }); return () => {}; },
  };
  store.onNotice(({ message }) => kit.toast(message));
  const loaded = store.start(source);
  account.mount();
  if (first) {
    source.loads[0](snapshot(change));
    await loaded;
    kit.startRouting();
  }

  const page = () => kit.shell.pages.childNodes.at(-1);
  const find = (test) => {
    const el = all(page()).find(test);
    assert.ok(el, 'no such element on the page');
    return el;
  };
  const named = (name) => find((el) => el.attrs['aria-label'] === name);
  const button = (text) => find((el) => el.tag === 'button' && shown(el) === text);
  const type = (name, value) => {
    const input = named(name);
    input.focus();
    input.value = value;
    input.fire('input');
    return input;
  };
  const enter = (name, value) => type(name, value).fire('change');
  // Answers the latest command with the household as it then is.
  const answer = async (next) => {
    source.sends.at(-1).resolve(snapshot(next, example.revision + source.sends.length));
    await settle();
  };
  const arrive = async (next, revision = example.revision + 10) => {
    source.revision(revision);
    source.loads.at(-1)(snapshot(next, revision));
    await settle();
  };
  const toasts = () => shown(kit.shell.layer);
  const sent = () => source.sends.map((s) => ({ type: s.command.type, args: s.command.args }));
  return { store, kit, source, storage, page, find, named, button, type, enter, answer, arrive, toasts, sent, load: (s) => source.loads[0](s) };
}

const targets = (p) => all(p.page()).filter((el) => el.classList.contains('ac-target')).map(shown);

test('goals of a person with no body details open empty, with no number made up', async (t) => {
  const p = await open(t, '#goals', newcomer);
  assert.deepEqual(targets(p), ['Calories Not set', 'Protein Not set', 'Fibre Not set']);
  for (const name of ['Age', 'Height', 'Weight']) assert.equal(p.named(name).value, '');
  assert.equal(all(p.page()).filter((el) => el.attrs['aria-checked'] === 'true' && /^(Female|Male|Lose|Maintain|Gain)$/.test(shown(el))).length, 0);
  assert.doesNotMatch(shown(p.page()), /NaN|null|undefined|Mostly sitting|Healthy/);
});

test('body details are sent once all are there, and nothing typed is lost meanwhile', async (t) => {
  const p = await open(t, '#goals', newcomer);
  p.button('Female').fire('click');
  p.enter('Age', '38');
  p.enter('Height', '168');
  p.button('Maintain').fire('click');
  p.named('Activity level').value = '2';
  p.named('Activity level').fire('change');
  assert.equal(p.source.sends.length, 0);

  await p.arrive((s) => { newcomer(s); s.me.name = 'Alexandra'; });
  assert.equal(p.named('Age').value, '38');

  p.type('Weight', '65');
  assert.deepEqual(targets(p), ['Calories 1,750 kcal', 'Protein 85 g', 'Fibre 25 g'], 'worked out while typing');
  p.named('Weight').fire('change');
  assert.deepEqual(p.sent(), [{ type: 'me.body', args: { sex: 'female', age: 38, heightCm: 168, weightKg: 65, activity: 2, aim: 'maintain', pace: null } }]);
});

test('the first activity level can be chosen by pressing where the slider stands', async (t) => {
  const p = await open(t, '#goals', newcomer);
  p.button('Male').fire('click');
  p.button('Gain').fire('click');
  p.enter('Age', '25');
  p.enter('Height', '175');
  p.enter('Weight', '70');
  p.named('Activity level').fire('click');
  assert.equal(p.sent()[0].args.activity, 0);
});

test('a refused first entry of body details keeps what was typed', async (t) => {
  const p = await open(t, '#goals', newcomer);
  p.button('Female').fire('click');
  p.button('Maintain').fire('click');
  p.named('Activity level').value = '2';
  p.named('Activity level').fire('change');
  p.enter('Age', '38');
  p.enter('Height', '168');
  p.enter('Weight', '65');
  p.source.sends[0].reject(failure('refused', { code: 'invalid', snapshot: snapshot(newcomer, example.revision + 1) }));
  await settle();
  assert.equal(p.named('Weight').value, '65');
  assert.match(p.toasts(), /Goals was not saved/);
});

test('body details sent later than typed give way to a newer change from elsewhere', async (t) => {
  const p = await open(t, '#goals');
  p.enter('Weight', '70');
  p.source.sends[0].reject(failure('unreachable'));
  await settle();
  p.store.retry();
  await p.answer((s) => { s.me.body.weightKg = 70; });
  await p.arrive((s) => { s.me.body.weightKg = 72; });
  assert.equal(p.named('Weight').value, '72');
});

test('a live change to the person leaves the field being typed in alone', async (t) => {
  const p = await open(t, '#goals');
  const weight = p.type('Weight', '7');
  await p.arrive((s) => { s.me.body.age = 39; s.me.body.weightKg = 66; });
  assert.equal(weight.value, '7');
  assert.equal(document.activeElement, weight);
  assert.equal(p.named('Age').value, '39');
});

test('a change to something a page does not show draws nothing', async (t) => {
  const p = await open(t, '#goals');
  const before = changes;
  await p.arrive((s) => { s.people[1].name = 'Sammy'; });
  assert.equal(changes, before);
});

test('one target of one\'s own is sent with the other two as they are, and going back sends none', async (t) => {
  const p = await open(t, '#goals', (s) => { s.me.overrides = { kcal: 1800, protein: null, fibre: null }; });
  p.enter('Fibre', '30');
  assert.deepEqual(p.sent()[0], { type: 'me.targets', args: { kcal: 1800, protein: null, fibre: 30 } });
  await p.answer((s) => { s.me.overrides = { kcal: 1800, protein: null, fibre: 30 }; });
  p.button('Suggested').fire('click');
  await p.answer();
  assert.deepEqual(p.sent()[1], { type: 'me.targets', args: { kcal: null, protein: null, fibre: null } });
});

test('a target and a weight typed with a decimal comma keep their fraction', async (t) => {
  const p = await open(t, '#goals', (s) => { s.me.overrides = { kcal: 1800, protein: null, fibre: null }; });
  p.enter('Fibre', '30,4');
  assert.deepEqual(p.sent()[0], { type: 'me.targets', args: { kcal: 1800, protein: null, fibre: 30 } });
  await p.answer();
  p.type('Weight', '6x');
  assert.equal(p.named('Weight').attrs['aria-invalid'], 'true');
  for (const value of ['6', '65', '65,', '65,5']) p.type('Weight', value);
  assert.equal(p.named('Weight').attrs['aria-invalid'], 'false');
  p.named('Weight').fire('change');
  assert.equal(p.sent()[1].args.weightKg, 65.5);
});

test('a thousands comma is not read as a decimal point', async () => {
  const { numberOf } = await import('../../app/js/account.js');
  for (const [text, n] of [
    ['1,040', 1040], ['1,800', 1800], ['12,500', 12500], ['1,040.5', 1040.5], ['1,000,000', 1000000],
    ['0,125', 0.125], ['12,5', 12.5], ['1,25', 1.25], ['1040,5', 1040.5], ['1,04,0', NaN],
  ]) assert.equal(numberOf(text), n, text);
});

test('a supplement amount takes a decimal comma, and what is not a number holds back Save', async (t) => {
  const p = await open(t, '#supplement/s-multi');
  const { save } = form(p);
  p.type('Iron, mg', '8x');
  p.enter('Iron, mg', '8x');
  assert.equal(p.named('Iron, mg').attrs['aria-invalid'], 'true');
  assert.equal(p.named('Iron, mg').value, '8x');
  assert.equal(save.disabled, true);
  p.enter('Iron, mg', '8,5');
  save.fire('click');
  assert.equal(p.sent()[0].args.amounts.iron, 8.5);
});

test('a change that is not saved says so, and says saved only once it is', async (t) => {
  const p = await open(t, '#settings');
  p.button('Dark').fire('click');
  p.source.sends[0].reject(failure('unreachable'));
  await settle();
  assert.match(p.toasts(), /Not saved/);
  all(p.kit.shell.layer).find((el) => shown(el) === 'Retry').fire('click');
  assert.doesNotMatch(p.toasts(), /(?<!Not )\bSaved/);
  await settle();
  await p.answer((s) => { s.me.settings.appearance = 'dark'; });
  await settle();
  assert.match(p.toasts(), /(?<!Not )\bSaved/);
});

test('pressing Retry while the page is already sending again claims nothing', async (t) => {
  const p = await open(t, '#settings');
  p.button('Dark').fire('click');
  p.source.sends[0].reject(failure('unreachable'));
  await settle();
  t.mock.timers.tick(1000);
  assert.equal(p.source.sends.length, 2, 'the store has begun to send it again');
  all(p.kit.shell.layer).find((el) => shown(el) === 'Retry').fire('click');
  p.source.sends[1].reject(failure('unreachable'));
  await settle();
  assert.doesNotMatch(p.toasts(), /(?<!Not |not )\bSaved/);
  assert.match(p.toasts(), /Still not saved/);
});

test('the household shows everyone, and a dash for a target nobody knows', async (t) => {
  const p = await open(t, '#household');
  const rows = all(p.page()).filter((el) => el.classList.contains('ac-person'));
  assert.equal(rows.length, 3);
  assert.match(shown(rows[2]), /Robin.*Calories –.*Protein –.*Fibre –/);
});

test('a refused change of role shows the role that holds', async (t) => {
  const p = await open(t, '#household');
  const select = p.named('Sam, role');
  select.value = 'admin';
  select.fire('change');
  assert.deepEqual(p.sent(), [{ type: 'member.role', args: { person: 'p-sam', role: 'admin' } }]);
  p.source.sends[0].reject(failure('refused', { code: 'not-allowed', snapshot: snapshot((s) => { s.me.role = 'member'; }, example.revision + 1) }));
  await settle();
  assert.match(p.toasts(), /Role was not saved/);
  assert.equal(all(p.page()).filter((el) => el.tag === 'select').length, 0, 'no longer an admin');
  assert.match(shown(p.page()), /Sam Member/);
});

test('a supplement needs a taker, and is added without choosing its colour', async (t) => {
  const p = await open(t, '#supplement');
  p.type('Name', 'Zinc');
  p.type('Serving', 'tablet');
  const save = all(p.page()).find((el) => el.tag === 'button' && shown(el) === 'Save');
  const alex = p.button('Alex');
  alex.fire('click');
  assert.equal(save.disabled, true);
  alex.fire('click');
  assert.equal(save.disabled, false);
  save.fire('click');
  const [{ type, args }] = p.sent();
  assert.equal(type, 'supplement.create');
  const { id, ...rest } = args;
  assert.match(id, /^[A-Za-z0-9_-]{1,64}$/);
  assert.deepEqual(rest, { name: 'Zinc', serving: 'tablet', perDay: 1, takers: ['p-alex'], amounts: {} });
});

test('a removed supplement is said to be removed once saved, and can be brought back', async (t) => {
  const p = await open(t, '#supplement/s-omega');
  p.button('Remove').fire('click');
  await settle();
  assert.doesNotMatch(p.toasts(), /removed/);
  await p.answer((s) => { s.supplements.pop(); });
  assert.match(p.toasts(), /Omega-3 removed/);
  all(p.kit.shell.layer).find((el) => shown(el) === 'Undo').fire('click');
  assert.deepEqual(p.sent().map((s) => s.type), ['supplement.remove', 'supplement.restore']);
  assert.match(shown(p.kit.shell.pages.childNodes[0]), /Omega-3/, 'back in the list under it');
});

test('a large photo is made small before it is sent, and a refusal is told', async (t) => {
  const p = await open(t, '#profile');
  const file = p.find((el) => el.attrs.type === 'file');
  file.files = [{ width: 4000, height: 3000 }];
  file.fire('change');
  await settle();
  assert.deepEqual(p.source.uploads[0].file, { type: 'image/webp', width: 512, height: 384 });
  p.source.uploads[0].reject(failure('refused', { code: 'invalid' }));
  await settle();
  assert.match(p.toasts(), /Picture not saved/);
});

test('a photo already small enough is still drawn again, so its original bytes are never sent', async (t) => {
  const p = await open(t, '#profile');
  const file = p.find((el) => el.attrs.type === 'file');
  const original = { type: 'image/jpeg', width: 100, height: 80 };
  file.files = [original];
  file.fire('change');
  await settle();
  assert.equal(p.source.uploads.length, 1);
  assert.notEqual(p.source.uploads[0].file, original);
  assert.deepEqual(p.source.uploads[0].file, { type: 'image/webp', width: 100, height: 80 });
});

test('a file that is no picture is not sent', async (t) => {
  const p = await open(t, '#profile');
  const file = p.find((el) => el.attrs.type === 'file');
  file.files = [{}];
  file.fire('change');
  await settle();
  assert.equal(p.source.uploads.length, 0);
  assert.match(p.toasts(), /could not be read/);
});

test('a name is saved when the field is left, and an emptied one is put back', async (t) => {
  const p = await open(t, '#profile');
  const name = p.named('Name');
  p.type('Name', '   ');
  name.blur();
  assert.equal(name.value, 'Alex');
  p.type('Name', ' Sasha ');
  name.blur();
  assert.deepEqual(p.sent(), [{ type: 'me.profile', args: { name: 'Sasha' } }]);
});

test('the appearance last saved is worn until the first snapshot, which then decides', async (t) => {
  const p = await open(t, '#', undefined, { storage: { appearance: 'dark' }, first: false });
  assert.equal(document.documentElement.dataset.theme, 'dark');
  p.load(snapshot((s) => { s.me.settings.appearance = 'light'; }));
  await settle();
  assert.equal(document.documentElement.dataset.theme, 'light');
  assert.equal(p.storage.appearance, 'light');
});

// The open form, its Save button and whether it has been left.
const form = (p) => {
  const el = p.page();
  return {
    save: all(el).find((x) => x.tag === 'button' && shown(x) === 'Save'),
    inert: () => !!all(el).find((x) => x.tag === 'div' && x.childNodes.some((k) => k.classList?.contains('field')))?.inert,
    open: () => !el.classList.contains('leave'),
  };
};
const multi = (s) => s.supplements[0];
const takerIn = (p, name) => p.find((x) => x.attrs.role === 'checkbox' && shown(x).includes(name));
const refuse = async (p, code, change) => {
  p.source.sends.at(-1).reject(failure('refused', { code, snapshot: snapshot(change, example.revision + 20) }));
  await settle();
};

test('saving a supplement sends only what was changed, with what the form opened on', async (t) => {
  const p = await open(t, '#supplement/s-multi');
  await p.arrive((s) => { multi(s).perDay = 3; multi(s).takers = ['p-alex']; });
  p.type('Name', 'Multi');
  p.enter('Iron, mg', '8');
  form(p).save.fire('click');
  assert.deepEqual(p.sent(), [{ type: 'supplement.update', args: {
    id: 's-multi', name: 'Multi', amounts: { vitaminC: 72, iron: 8 },
    was: { name: 'Multivitamin', amounts: { vitaminC: 72, iron: 5.6 } },
  } }]);
});

test('saving a supplement with nothing changed sends nothing', async (t) => {
  const p = await open(t, '#supplement/s-multi');
  takerIn(p, 'Sam').fire('click');
  takerIn(p, 'Sam').fire('click');
  const f = form(p);
  f.save.fire('click');
  assert.deepEqual(p.sent(), []);
  assert.equal(f.open(), false);
});

test('an edit that meets a newer change stays open, and saving again keeps the other change', async (t) => {
  const p = await open(t, '#supplement/s-multi');
  p.enter('Iron, mg', '8');
  takerIn(p, 'Sam').fire('click');
  const f = form(p);
  f.save.fire('click');
  await refuse(p, 'changed', (s) => { multi(s).perDay = 2; multi(s).amounts = { vitaminC: 90, iron: 5.6 }; multi(s).takers = ['p-alex', 'p-sam', 'p-robin']; });
  assert.equal(f.open(), true);
  assert.equal(f.inert(), false);
  assert.match(p.toasts(), /Multivitamin was not saved/);
  assert.equal(p.named('Iron, mg').value, '8');
  assert.equal(p.named('Vitamin C, mg').value, '90');
  f.save.fire('click');
  assert.deepEqual(p.sent()[1].args, {
    id: 's-multi', takers: ['p-alex', 'p-robin'], amounts: { vitaminC: 90, iron: 8 },
    was: { takers: ['p-alex', 'p-sam', 'p-robin'], amounts: { vitaminC: 90, iron: 5.6 } },
  });
});

test('a new supplement stays in its inert form until saved, and keeps everything when refused', async (t) => {
  const p = await open(t, '#supplement');
  p.type('Name', 'Zinc');
  p.type('Serving', 'tablet');
  p.enter('Zinc, mg', '10');
  const f = form(p);
  f.save.fire('click');
  assert.equal(f.open(), true);
  assert.equal(f.inert(), true);
  assert.equal(f.save.disabled, true);
  await refuse(p, 'invalid');
  assert.equal(f.open(), true);
  assert.equal(f.inert(), false);
  assert.equal(f.save.disabled, false);
  assert.equal(p.named('Zinc, mg').value, '10');
  f.save.fire('click');
  assert.equal(p.sent()[1].args.id, p.sent()[0].args.id);
  await p.answer();
  assert.equal(f.open(), false);
});

test('a supplement kept to be sent later closes its form', async (t) => {
  const p = await open(t, '#supplement/s-multi');
  p.type('Name', 'Multi');
  const f = form(p);
  f.save.fire('click');
  p.source.sends[0].reject(failure('unreachable'));
  await settle();
  assert.equal(f.open(), false);
  assert.match(p.toasts(), /Not saved/);
});

const notSaved = (p) => /Not saved/.test(shown(p.page()));
const leaving = () => {
  const e = new Event('beforeunload', { cancelable: true });
  window.dispatchEvent(e);
  return e.defaultPrevented;
};

test('body details typed with no connection are marked, and sent when it returns', async (t) => {
  const p = await open(t, '#goals');
  assert.equal(notSaved(p), false);
  p.source.online(false);
  p.enter('Weight', '70');
  assert.equal(p.sent().length, 0);
  assert.equal(p.named('Weight').value, '70');
  assert.equal(notSaved(p), true);
  assert.equal(leaving(), true);
  assert.doesNotMatch(JSON.stringify(p.storage), /weightKg/);

  p.source.online(true);
  // Each load is answered with what was changed elsewhere meanwhile.
  for (let answered = 1; answered < p.source.loads.length; answered++) {
    p.source.loads[answered](snapshot((s) => { s.me.body.age = 50; }, example.revision + 5));
    await settle();
  }
  assert.equal(p.sent().length, 1);
  assert.equal(p.sent()[0].args.weightKg, 70);
  assert.equal(p.sent()[0].args.age, 50, 'a change made elsewhere meanwhile is not undone');
  await p.answer((s) => { s.me.body.weightKg = 70; s.me.body.age = 50; });
  assert.equal(notSaved(p), false);
  assert.equal(leaving(), false);
});

test('a half-filled form of body details is marked as not saved until emptied', async (t) => {
  const p = await open(t, '#goals', newcomer);
  p.enter('Age', '38');
  assert.equal(notSaved(p), true);
  assert.equal(leaving(), true);
  p.enter('Age', '');
  assert.equal(notSaved(p), false);
  assert.equal(leaving(), false);
});

test('after the sign-in has run out, a change asks for a reload', async (t) => {
  const p = await open(t, '#settings');
  p.source.revision(example.revision + 5);
  p.source.loads.at(-1).reject(failure('expired'));
  await settle();
  p.kit.toast('something else');
  t.mock.timers.tick(1000);
  await settle();
  p.button('Dark').fire('click');
  assert.match(p.toasts(), /Reload the page to sign in again/);
  assert.equal(p.sent().length, 0);
});

test('an edit refused a second time still holds what was typed', async (t) => {
  const p = await open(t, '#supplement/s-multi');
  p.enter('Iron, mg', '8');
  const f = form(p);
  f.save.fire('click');
  await refuse(p, 'changed', (s) => { multi(s).amounts = { vitaminC: 90, iron: 5.6 }; });
  f.save.fire('click');
  await refuse(p, 'invalid', (s) => { multi(s).amounts = { vitaminC: 90, iron: 5.6 }; });
  assert.equal(p.named('Iron, mg').value, '8');
});

const replaced = (p) => all(p.page()).filter((el) => el.classList.contains('ds-replaces')).map(shown);

test('what someone else saved where I typed is said, and kept up to date before a save writes over it', async (t) => {
  const p = await open(t, '#supplement/s-multi');
  p.type('Serving', 'capsule');
  p.enter('Iron, mg', '8');
  takerIn(p, 'Sam').fire('click');
  const f = form(p);
  f.save.fire('click');
  const theirs = (s) => { multi(s).serving = 'drop'; multi(s).perDay = 2; multi(s).amounts = { vitaminC: 90 }; multi(s).takers = ['p-alex', 'p-sam', 'p-robin']; };
  await refuse(p, 'changed', theirs);
  assert.deepEqual(replaced(p), ['Serving now: drop', 'Taken by now: Alex, Sam, Robin', 'Iron now: none']);
  assert.equal(p.named('Serving').value, 'capsule');
  await p.arrive((s) => { theirs(s); multi(s).serving = 'spoon'; }, example.revision + 30);
  assert.equal(replaced(p)[0], 'Serving now: spoon');
  assert.equal(p.named('Serving').value, 'capsule');
  f.save.fire('click');
  assert.equal(p.sent()[1].args.was.serving, 'spoon');
});

test('a supplement saved or goals closed give focus back to the redrawn control that opened them', async (t) => {
  const p = await open(t, '#goals');
  const rowOf = () => all(p.kit.shell.pages.childNodes[0]).find((el) => el.classList.contains('ac-supp'));
  const row = rowOf();
  row.focus();
  row.fire('click');
  p.enter('Iron, mg', '8');
  form(p).save.fire('click');
  await p.answer((s) => { multi(s).amounts.iron = 8; });
  assert.notEqual(rowOf(), row);
  assert.equal(document.activeElement, rowOf());
  // Nor is it lost when the list is drawn again under it.
  await p.arrive((s) => { multi(s).amounts.iron = 8; multi(s).perDay = 2; }, example.revision + 30);
  assert.equal(document.activeElement, rowOf());
});

test('closing goals opened from the household gives focus back to the button, though its row was drawn again', async (t) => {
  const p = await open(t, '#household');
  const edit = p.button('Edit goals');
  edit.focus();
  edit.fire('click');
  await p.arrive((s) => { s.people[0].targets.kcal = 1700; });
  p.find((el) => el.tag === 'button' && shown(el) === 'Back').fire('click');
  assert.notEqual(document.activeElement, edit);
  assert.equal(shown(document.activeElement), 'Edit goals');
  await p.arrive((s) => { s.people[0].targets.kcal = 1800; }, example.revision + 30);
  assert.equal(shown(document.activeElement), 'Edit goals');
  assert.equal(document.activeElement.isConnected, true);
});

test('body details that have not reached the server are marked', async (t) => {
  const p = await open(t, '#goals');
  p.enter('Weight', '70');
  p.source.sends[0].reject(failure('unreachable'));
  await settle();
  assert.equal(notSaved(p), true);
});

const otherPerson = (s) => { s.me.id = 'p-sam'; s.me.name = 'Sam'; };

test('body details typed by one person are dropped when another signs in', async (t) => {
  const p = await open(t, '#goals');
  p.source.online(false);
  p.enter('Weight', '70');
  p.source.online(true);
  for (let answered = 1; answered < p.source.loads.length; answered++) {
    p.source.loads[answered](snapshot(otherPerson, example.revision + 5));
    await settle();
  }
  assert.equal(p.sent().length, 0);
  assert.equal(leaving(), false);
});

test('body details on their way when another signs in are not taken back', async (t) => {
  const p = await open(t, '#goals');
  p.enter('Weight', '70');
  await p.arrive(otherPerson);
  assert.equal(leaving(), false);
});

test('leaving for another person\'s page asks about nothing typed by the one before', async (t) => {
  const p = await open(t, '#goals');
  p.source.online(false);
  p.enter('Weight', '70');
  let reloads = 0;
  let asked;
  location.reload = () => { reloads++; asked = leaving(); };
  p.source.online(true);
  for (let answered = 1; answered < p.source.loads.length; answered++) {
    p.source.loads[answered](snapshot(otherPerson, example.revision + 5));
    await settle();
  }
  assert.deepEqual([reloads, asked], [1, false]);
});

test('every time zone the browser knows can be chosen, with UTC and the one now set', async (t) => {
  const p = await open(t, '#zone', (s) => { s.me.timeZone = 'Etc/GMT-5'; });
  const offered = () => all(p.page()).filter((el) => el.classList.contains('row-title')).map(shown);
  // Some browsers still give these by the names from before.
  const now = { 'Asia/Calcutta': 'Asia/Kolkata', 'Europe/Kiev': 'Europe/Kyiv', 'Asia/Saigon': 'Asia/Ho_Chi_Minh' };
  for (const zone of Intl.supportedValuesOf('timeZone')) if (now[zone]) assert.ok(!offered().includes(zone) && offered().includes(now[zone]), zone);
  for (const zone of ['Europe/Berlin', 'America/New_York', 'UTC', 'Etc/GMT-5']) assert.ok(offered().includes(zone), zone);
  assert.ok(offered().length > 400);
  assert.equal(new Set(offered()).size, offered().length);
  p.type('Search time zones', 'new york');
  p.named('Search time zones').fire('input');
  assert.deepEqual(offered(), ['America/New_York']);
});

/* ---------- the mark on what was not saved ---------- */

const mark = (p) => all(p.page()).find((el) => el.classList.contains('k-unsaved') && !el.hidden);

const unsavedOn = {
  profile: (p) => { p.named('Name').focus(); p.named('Name').value = 'Alexandra'; p.named('Name').blur(); },
  settings: (p) => p.button('Sunday').fire('click'),
  household: (p) => { const role = p.named('Sam, role'); role.value = 'admin'; role.fire('change'); },
  goals: (p) => p.enter('Weight', '70'),
};
for (const [route, change] of Object.entries(unsavedOn)) {
  test(`${route} keeps a mark on an unsaved change, and the mark sends it again`, async (t) => {
    const p = await open(t, `#${route}`);
    assert.equal(mark(p), undefined);
    change(p);
    p.source.sends[0].reject(failure('unreachable'));
    await settle();
    assert.ok(mark(p));
    const sends = p.source.sends.length;
    mark(p).fire('click');
    assert.equal(p.source.sends.length, sends + 1);
    await p.answer();
    assert.equal(mark(p), undefined);
  });
}

test('a supplement not saved is marked on the goals list it went back to', async (t) => {
  const p = await open(t, '#goals');
  p.find((el) => el.classList.contains('ac-supp')).fire('click');
  p.enter('Iron, mg', '8');
  const f = form(p);
  f.save.fire('click');
  p.source.sends[0].reject(failure('unreachable'));
  await settle();
  assert.equal(f.open(), false, 'the form closed');
  assert.ok(mark(p));
});

// The server answers reads and fails every write, until the store stops sending.
async function giveUp(t, p) {
  const failed = p.source.sends.length - 1;
  for (let n = 0; n < 5; n++) {
    p.source.sends[failed + n].reject(failure('failed'));
    await settle();
    p.source.loads.at(-1)(snapshot(undefined, example.revision));
    await settle();
    t.mock.timers.tick(60000);
  }
  assert.equal(p.source.sends.length, failed + 5);
}

const back = async (t, p) => {
  p.find((el) => el.classList.contains('back')).fire('click');
  await settle();
  t.mock.timers.tick(1000);
  await settle();
};

test('a change given up stays marked on its page until the page is left', async (t) => {
  const p = await open(t, '#household');
  p.button('Edit goals').fire('click');
  p.button('Suggested').fire('click');
  await giveUp(t, p);
  t.mock.timers.tick(60000);
  assert.ok(mark(p));
  await back(t, p);
  p.button('Edit goals').fire('click');
  assert.equal(mark(p), undefined);
});

test('a change given up while its page was shut is told when the page is next opened', async (t) => {
  const p = await open(t, '#household');
  p.button('Edit goals').fire('click');
  p.enter('Weight', '70');
  await back(t, p);
  await giveUp(t, p);
  p.button('Edit goals').fire('click');
  assert.ok(mark(p));
  mark(p).fire('click');
  assert.equal(mark(p), undefined);
});

test('a household whose first load failed says so and fills in once a retry works', async (t) => {
  const p = await open(t, '#household', null, { first: false });
  p.source.loads[0].reject(failure('unreachable'));
  await settle();
  p.kit.startRouting();
  assert.match(shown(p.page()), /Household did not load/);
  p.button('Try again').fire('click');
  p.source.loads.at(-1)(snapshot());
  await settle();
  assert.doesNotMatch(shown(p.page()), /did not load/);
  assert.match(shown(p.page()), /Sam/);
});

const takers = (p) => all(p.page()).filter((el) => el.classList.contains('ac-taker'))
  .map((el) => `${el.childNodes[1].textContent} ${el.attrs['aria-checked']}`);
const takenBy = (p) => shown(p.page()).includes('Taken by');

test('an open new supplement offers who joins and keeps what was typed and chosen', async (t) => {
  const alone = (s) => { s.people = [s.people[0]]; };
  const p = await open(t, '#supplement', alone);
  assert.equal(takenBy(p), false);
  p.type('Name', 'Zinc');
  p.type('Serving', '1 tablet');
  const couple = (s) => { s.people.pop(); };
  await p.arrive(couple);
  assert.equal(takenBy(p), true);
  assert.deepEqual(takers(p), ['Alex true', 'Sam false']);
  assert.equal(p.named('Name').value, 'Zinc');

  p.find((el) => el.classList.contains('ac-taker') && el.childNodes[1].textContent === 'Sam').fire('click');
  await p.arrive(undefined, example.revision + 11);
  assert.deepEqual(takers(p), ['Alex true', 'Sam true', 'Robin false']);

  await p.arrive(alone, example.revision + 12);
  assert.equal(takenBy(p), false);
  p.button('Save').fire('click');
  assert.deepEqual(p.sent()[0].args.takers, [example.me.id]);
});

test('a taker who leaves the household is not a change an open supplement sends', async (t) => {
  const both = (s) => { s.supplements[0].takers = [s.people[0].id, s.people[1].id]; };
  const p = await open(t, '#supplement/s-multi', both);
  await p.arrive((s) => { s.supplements[0].takers = [s.people[0].id]; s.people = [s.people[0]]; });
  p.type('Name', 'Daily');
  p.button('Save').fire('click');
  assert.deepEqual(Object.keys(p.sent()[0].args).sort(), ['id', 'name', 'was']);
});
