import assert from 'node:assert/strict';
import { test } from 'node:test';

// The screens' modules look up the page's frame as they load; these tests draw nothing.
globalThis.document = { getElementById: () => ({ addEventListener() {} }) };
const { draftOf, fieldsOf, changesOf, unnamedIngredient, placing, matching, reconcile } = await import('../../app/js/dishes.js');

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

test('putting a dish on a meal says what it held, and undo is the exact opposite', () => {
  const { put, undo } = placing('2026-03-04', 'main', 'new', 'old');
  assert.deepEqual(put, { date: '2026-03-04', slot: 'main', dish: 'new', was: 'old' });
  assert.deepEqual(undo, { date: '2026-03-04', slot: 'main', dish: 'old', was: 'new' });
  assert.equal(placing('2026-03-04', 'main', 'new', null).undo.dish, null);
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
