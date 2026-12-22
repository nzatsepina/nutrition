// All data here is invented: people, dishes, amounts, stock and targets.

export const TODAY_INDEX = 2; // Wednesday, fixed so every render is the same
export const WEEKDAYS = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'];
export const WEEKDAYS_SHORT = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];

export const people = [
  {
    id: 'alex', name: 'Alex Example', firstName: 'Alex', email: 'alex@example.com', picture: null,
    timeZone: 'Asia/Almaty', role: 'admin', signedIn: true,
    targets: { kcal: 1750, proteinG: 85, fibreG: 25 },
  },
  {
    id: 'sam', name: 'Sam Example', firstName: 'Sam', email: 'sam@example.com', picture: null,
    timeZone: 'Asia/Almaty', role: 'member', signedIn: false,
    targets: { kcal: 1900, proteinG: 110, fibreG: 32 },
  },
];

// Body details are invented, and kept only for the signed-in person.
export const goals = {
  alex: { sex: 'female', age: 38, heightCm: 168, weightKg: 65, activity: 2, aim: 'maintain', pace: null, override: null },
};

export const goalOptions = {
  sex: ['female', 'male'],
  activity: ['Mostly sitting', 'Lightly active', 'Moderately active', 'Very active', 'Extremely active'],
  aim: ['lose', 'maintain', 'gain'],
  pace: [0.25, 0.5],
};

// Amounts are what one serving holds, in the unit each nutrient has in `nutrients`.
export const supplements = [
  {
    id: 'multivitamin', name: 'Multivitamin', serving: 'tablet', perDay: 1, takers: ['alex', 'sam'], colour: 0,
    amounts: {
      vitaminA: 480, vitaminC: 72, vitaminD: 3.75, vitaminE: 6, vitaminK: 22.5, vitaminB1: 0.99, vitaminB2: 0.98, vitaminB3: 9.6, vitaminB6: 0.98,
      folate: 120, vitaminB12: 1.5, calcium: 160, iron: 5.6, magnesium: 94, zinc: 5, selenium: 33, iodine: 105, biotin: 20, copper: 0.3,
    },
  },
  {
    id: 'omega3', name: 'Omega-3', serving: 'capsule', perDay: 1, takers: ['alex'], colour: 1,
    amounts: { vitaminA: 40, vitaminD: 0.75, vitaminE: 1, omega3: 200 },
  },
];

export const settings = { appearance: 'system', weekStart: 'monday' };

// ---- dishes

// Alex's portion: [kcal, protein g, fibre g, fat g]; carbohydrate is what is left of the energy.
function nutrition([kcal, proteinG, fibreG, fatG]) {
  return { kcal, proteinG, fibreG, fatG, carbG: Math.round((kcal - 9 * fatG - 4 * proteinG) / 4) };
}

const D = (id, name, oneLine, cookMin, n, ingredients, steps, extra = {}) => ({
  id, name, oneLine, cookMin, newToYou: false, batch: null,
  nutrition: nutrition(n),
  ingredients: ingredients.map(([item, amount]) => ({ name: item, amount })),
  steps,
  ...extra,
});

export const dishes = [
  D('oats', 'Oat porridge with apple and walnuts', 'Creamy oats cooked in milk with grated apple, walnuts and cinnamon', 15,
    [330, 16, 9, 11],
    [['Rolled oats', '60 g'], ['Milk', '200 ml'], ['Apple', '1 small'], ['Walnuts', '20 g'], ['Ground cinnamon', '1 pinch'], ['Honey', '1 tsp']],
    ['Bring the milk to a gentle simmer.', 'Stir in the oats and a pinch of salt.', 'Cook for 6 minutes, stirring often.', 'Grate in the apple and cook for 2 more minutes.', 'Spoon into a bowl and top with chopped walnuts.', 'Finish with cinnamon and honey.']),
  D('syrniki', 'Syrniki with sour cream', 'Pan-fried curd pancakes with a spoon of sour cream and berries', 25,
    [340, 25, 5, 12],
    [['Cottage cheese', '150 g'], ['Egg', '1'], ['Wheat flour', '2 tbsp'], ['Sugar', '1 tsp'], ['Sunflower oil', '1 tsp'], ['Sour cream', '1 tbsp'], ['Fresh berries', '60 g']],
    ['Mash the cottage cheese with the egg and sugar.', 'Stir in the flour to make a thick dough.', 'Shape four small rounds and dust with flour.', 'Fry in a little oil for 3 minutes per side until golden.', 'Serve warm with sour cream and berries.']),
  D('omelette', 'Spinach omelette with rye toast', 'Soft two-egg omelette folded around wilted spinach', 15,
    [350, 26, 5, 19],
    [['Eggs', '2'], ['Fresh spinach', '60 g'], ['Hard cheese', '20 g'], ['Butter', '1 tsp'], ['Rye bread', '1 slice'], ['Salt', '1 pinch']],
    ['Whisk the eggs with a pinch of salt.', 'Wilt the spinach in butter for one minute.', 'Pour in the eggs and stir gently until they begin to set.', 'Scatter the grated cheese and fold the omelette.', 'Toast the rye bread and serve alongside.']),
  D('cottage', 'Cottage cheese bowl with berries and seeds', 'Cold curd with berries, pumpkin seeds and a drizzle of honey', 5,
    [320, 28, 6, 9],
    [['Cottage cheese', '200 g'], ['Fresh berries', '80 g'], ['Pumpkin seeds', '15 g'], ['Honey', '1 tsp'], ['Lemon zest', '1 pinch']],
    ['Spoon the cottage cheese into a bowl.', 'Rinse the berries and pile them on top.', 'Toast the pumpkin seeds in a dry pan for 2 minutes.', 'Scatter the seeds and add the lemon zest.', 'Drizzle with honey.']),

  D('pelmeni', 'Pelmeni with sour cream and cabbage salad', 'Meat dumplings in broth, served with sour cream and a crisp salad', 35,
    [1040, 43, 10, 42],
    [['Frozen pelmeni', '300 g'], ['Sour cream', '2 tbsp'], ['White cabbage', '150 g'], ['Cucumber', '1'], ['Fresh dill', '1 small bunch'], ['Sunflower oil', '2 tsp'], ['Butter', '10 g'], ['Black pepper', '1 pinch']],
    ['Shred the cabbage and slice the cucumber.', 'Dress the salad with oil, salt and chopped dill.', 'Boil salted water with a bay leaf.', 'Add the pelmeni and stir once so they do not stick.', 'Cook until they float, then 5 minutes more.', 'Drain, toss with butter and pepper.', 'Serve with sour cream and the salad.']),
  D('plov', 'Beef plov with carrots and chickpeas', 'Slow-cooked rice with beef, yellow carrots, chickpeas and cumin', 90,
    [1050, 36, 7, 40],
    [['Beef, braising cut', '160 g'], ['Long-grain rice', '110 g'], ['Carrots', '150 g'], ['Onion', '1'], ['Dried chickpeas, soaked', '40 g'], ['Sunflower oil', '3 tbsp'], ['Ground cumin', '1 tsp'], ['Garlic', '1 head'], ['Salt', '1 tsp']],
    ['Soak the chickpeas overnight and rinse the rice until clear.', 'Heat the oil in a heavy pot and brown the beef in cubes.', 'Add sliced onion and cook until deep golden.', 'Add the carrots in thick strips and the chickpeas.', 'Pour in hot water to just cover and simmer for 30 minutes.', 'Spread the rice on top, tuck in the garlic and add cumin.', 'Add water to 1 cm above the rice and cook uncovered until absorbed.', 'Cover and rest on low heat for 20 minutes, then mix.'],
    { taste: 'love' }),
  D('stroganoff', 'Slow-cooked beef stroganoff with mushroom sauce and buttered egg noodles', 'Tender beef in a sour cream sauce over noodles', 45,
    [960, 37, 10, 40],
    [['Beef, braising cut', '180 g'], ['Chestnut mushrooms', '120 g'], ['Onion', '1 small'], ['Sour cream', '2 tbsp'], ['Egg noodles', '70 g dry'], ['Butter', '15 g'], ['Tomato paste', '1 tsp'], ['Wheat flour', '1 tbsp'], ['Black pepper', '1 pinch']],
    ['Slice the beef into strips and pat dry.', 'Brown it in batches in a hot pan and set aside.', 'Cook the onion and mushrooms until golden.', 'Stir in the tomato paste and flour for one minute.', 'Add a cup of water, return the beef and simmer gently.', 'Cook for 25 minutes until the beef is tender.', 'Boil the noodles and toss them with butter.', 'Stir the sour cream into the sauce off the heat.', 'Serve the beef over the noodles.']),
  D('cutlets', 'Chicken cutlets with buckwheat and beet salad', 'Juicy minced chicken patties on buckwheat with a grated beet salad', 50,
    [1030, 38, 8, 34],
    [['Chicken breast, minced', '200 g'], ['Buckwheat', '90 g dry'], ['Onion', '1 small'], ['Egg', '1'], ['Beetroot, cooked', '120 g'], ['Sunflower oil', '2 tbsp'], ['Sour cream', '1 tbsp'], ['Garlic', '1 clove']],
    ['Mix the mince with grated onion, egg and salt.', 'Shape into four oval patties.', 'Rinse the buckwheat and simmer in twice its volume of water for 15 minutes.', 'Fry the patties for 5 minutes per side.', 'Grate the beetroot and dress with garlic and sour cream.', 'Serve the cutlets on the buckwheat with the salad.']),
  D('burgers', 'Homemade burgers with potato wedges and coleslaw', 'Two beef patties with cheese in a soft bun, wedges and crunchy slaw', 50,
    [1070, 50, 9, 46],
    [['Minced beef', '220 g'], ['Burger bun', '1'], ['Hard cheese', '30 g'], ['Potatoes', '250 g'], ['Red cabbage', '100 g'], ['Tomato', '1'], ['Pickled gherkins', '3 slices'], ['Sunflower oil', '2 tbsp']],
    ['Heat the oven to 220 C.', 'Cut the potatoes into wedges, toss with oil and salt, and bake for 35 minutes.', 'Shape the beef into two thin patties.', 'Sear the patties for 3 minutes per side and top with cheese.', 'Shred the cabbage and dress it with a spoon of yoghurt.', 'Toast the bun and build the burger with tomato and gherkins.', 'Serve with the wedges and the slaw.']),
  D('manti', 'Steamed manti with garlic yoghurt', 'Hand-folded lamb and onion dumplings, steamed and served with yoghurt', 80,
    [1000, 44, 9, 38],
    [['Minced beef', '200 g'], ['Wheat flour', '150 g'], ['Onions', '2'], ['Pumpkin, diced', '60 g'], ['Yoghurt', '100 g'], ['Garlic', '1 clove'], ['Black pepper', '1 pinch'], ['Butter', '10 g']],
    ['Knead flour, water and salt into a firm dough and rest it for 30 minutes.', 'Mix the mince with finely diced onion, pumpkin and pepper.', 'Roll the dough thin and cut into squares.', 'Place a spoon of filling in each and pinch the corners to the middle.', 'Oil the steamer and arrange the manti without touching.', 'Steam for 40 minutes.', 'Stir crushed garlic into the yoghurt and serve alongside.'],
    { newToYou: true }),
  D('pizza', 'Homemade pizza with vegetables and mozzarella', 'Thin crust, tomato sauce, peppers and mozzarella, with a green salad', 60,
    [1060, 40, 8, 36],
    [['Wheat flour', '180 g'], ['Dry yeast', '1 sachet'], ['Mozzarella', '125 g'], ['Tomato passata', '80 ml'], ['Bell pepper', '1'], ['Mushrooms', '60 g'], ['Olive oil', '1 tbsp'], ['Lettuce', '1 handful'], ['Parmesan', '15 g']],
    ['Mix flour, yeast, salt and warm water into a soft dough.', 'Knead for 8 minutes and let it rise for an hour.', 'Heat the oven to its highest setting with a tray inside.', 'Stretch the dough thin and spread with passata.', 'Add sliced pepper, mushrooms and torn mozzarella.', 'Bake for 10 minutes until the edge blisters.', 'Finish with parmesan and serve with the salad.'],
    { taste: 'fine' }),

  D('chicken-noodle', 'Chicken noodle soup', 'Clear chicken broth with thin noodles, carrot and dill', 40,
    [380, 26, 6, 9],
    [['Chicken breast', '120 g'], ['Egg noodles', '40 g dry'], ['Carrot', '1'], ['Onion', '1 small'], ['Potato', '1 small'], ['Fresh dill', '1 small bunch']],
    ['Simmer the chicken in salted water for 20 minutes.', 'Lift out the chicken and shred it.', 'Add diced potato, carrot and onion to the broth.', 'Cook for 10 minutes, then add the noodles.', 'Return the chicken and stir in the dill.']),
  D('lentil', 'Red lentil soup with lemon', 'Smooth lentil soup with cumin and a squeeze of lemon', 35,
    [400, 24, 13, 8],
    [['Red lentils', '80 g'], ['Carrot', '1'], ['Onion', '1'], ['Garlic', '2 cloves'], ['Ground cumin', '1 tsp'], ['Tomato paste', '1 tbsp'], ['Lemon', '1/2'], ['Olive oil', '1 tbsp']],
    ['Soften the onion, carrot and garlic in oil.', 'Stir in cumin and tomato paste.', 'Add the lentils and plenty of water.', 'Simmer for 20 minutes until soft.', 'Blend half of the soup for a creamy texture.', 'Finish with lemon juice and pepper.'],
    { batch: { cookDay: 1, eatDay: 3 }, taste: 'love' }),
  D('lagman', 'Lagman soup', 'Hand-pulled noodles in a spiced beef and pepper broth', 70,
    [420, 22, 9, 14],
    [['Beef, braising cut', '80 g'], ['Lagman noodles', '70 g'], ['Bell pepper', '1'], ['Tomato', '1'], ['Carrot', '1'], ['Kidney beans, canned', '50 g'], ['Garlic', '2 cloves'], ['Smoked paprika', '1 tsp'], ['Sunflower oil', '1 tbsp']],
    ['Brown the diced beef in oil.', 'Add carrot, pepper and garlic and cook for 5 minutes.', 'Stir in the tomato and paprika.', 'Add water and simmer for 40 minutes.', 'Add the beans in the last 5 minutes.', 'Boil the noodles separately and drain.', 'Place noodles in a bowl and ladle the broth over.'],
    { newToYou: true, taste: 'fine' }),
  D('mushroom-cream', 'Mushroom cream soup with rye croutons', 'Velvety mushroom soup with thyme and crisp rye croutons', 35,
    [380, 16, 6, 22],
    [['Chestnut mushrooms', '150 g'], ['Onion', '1 small'], ['Potato', '1 small'], ['Cream, 10%', '50 ml'], ['Rye bread', '1 slice'], ['Butter', '10 g'], ['Fresh thyme', '2 sprigs']],
    ['Fry the onion and mushrooms in butter until golden.', 'Add diced potato, thyme and water.', 'Simmer for 15 minutes.', 'Blend until smooth and stir in the cream.', 'Bake cubes of rye bread until crisp and scatter on top.'],
    { newToYou: true }),
  D('borscht', 'Borscht with sour cream', 'Beetroot and cabbage soup with potato, dill and a spoon of sour cream', 75,
    [390, 18, 9, 14],
    [['Beetroot', '1 medium'], ['White cabbage', '100 g'], ['Potato', '1'], ['Carrot', '1'], ['Beef, braising cut', '60 g'], ['Tomato paste', '1 tbsp'], ['Sour cream', '1 tbsp'], ['Fresh dill', '1 small bunch']],
    ['Simmer the beef in water for 40 minutes.', 'Grate the beetroot and carrot and fry with tomato paste.', 'Add potato cubes to the broth and cook for 10 minutes.', 'Add the cabbage and the fried vegetables.', 'Cook for 10 minutes more and season.', 'Serve with sour cream and dill.'],
    { batch: { cookDay: 5, eatDay: 6 }, taste: 'love' }),
];

export const dishById = Object.fromEntries(dishes.map((d) => [d.id, d]));

// ---- the week

// Per day: breakfast, midday meal, evening meal. The main meal is the evening one on
// weekdays and the midday one on weekends.
const PLAN = [
  ['oats', 'chicken-noodle', 'pelmeni'],
  ['syrniki', 'lentil', 'plov'],
  ['omelette', 'lagman', 'stroganoff'],
  ['cottage', 'lentil', 'cutlets'],
  ['oats', 'mushroom-cream', 'burgers'],
  ['omelette', 'manti', 'borscht'],
  ['cottage', 'pizza', 'borscht'],
];

export function buildDay(i) {
  const date = new Date(Date.UTC(2026, 11, 21 + i)).toISOString().slice(0, 10);
  const weekend = i >= 5;
  const [early, midday, evening] = PLAN[i];
  const slots = weekend
    ? [['breakfast', early], ['main', midday], ['other', evening]]
    : [['breakfast', early], ['other', midday], ['main', evening]];
  return {
    date, weekday: WEEKDAYS[i], short: WEEKDAYS_SHORT[i],
    meals: slots.map(([slot, dish], n) => ({ id: `m-${date}-${n + 1}`, slot, dish, isMain: slot === 'main' })),
  };
}

export const initialTaste = Object.fromEntries(dishes.filter((d) => d.taste).map((d) => [d.id, d.taste]));

// ---- shopping

export const shopLists = [
  { id: 'market', name: 'Open market', day: 'Sat' },
  { id: 'delivery', name: 'Delivery cart', day: 'Sun' },
  { id: 'topup', name: 'Top-up cart', day: 'Wed' },
];

// [list, name, qty, unit, stock item it restocks or null, needed-for as dish:day]
const SHOP = [
  ['market', 'Beef, braising cut', 0.9, 'kg', 'k-beef', ['stroganoff:2', 'plov:1', 'borscht:5']],
  ['market', 'Minced beef', 0.6, 'kg', 'k-mince', ['burgers:4', 'manti:5']],
  ['market', 'Chicken breast, skinless', 0.8, 'kg', 'k-chicken', ['chicken-noodle:0', 'cutlets:3']],
  ['market', 'Chestnut mushrooms', 500, 'g', 'k-mushrooms', ['stroganoff:2', 'mushroom-cream:4', 'pizza:6']],
  ['market', 'Mozzarella', 2, 'balls', 'k-mozzarella', ['pizza:6']],
  ['market', 'Carrots', 1.5, 'kg', null, ['plov:1', 'lentil:1', 'chicken-noodle:0', 'lagman:2']],
  ['market', 'Onions', 1, 'kg', null, ['plov:1', 'stroganoff:2', 'manti:5', 'borscht:5']],
  ['market', 'Beetroot', 4, 'pcs', null, ['borscht:5', 'cutlets:3']],
  ['market', 'Potatoes, floury, for wedges', 1.5, 'kg', null, ['burgers:4', 'borscht:5']],
  ['market', 'Fresh dill and parsley', 2, 'bunches', null, ['pelmeni:0', 'chicken-noodle:0', 'borscht:5']],
  ['market', 'Ripe tomatoes', 6, 'pcs', null, ['burgers:4', 'lagman:2']],
  ['market', 'Bell peppers, mixed colours', 4, 'pcs', null, ['lagman:2', 'pizza:6']],

  ['delivery', 'Long-grain rice', 1, 'kg', 'k-rice', ['plov:1']],
  ['delivery', 'Dried chickpeas', 500, 'g', 'k-chickpeas', ['plov:1']],
  ['delivery', 'Egg noodles', 400, 'g', 'k-noodles', ['stroganoff:2', 'chicken-noodle:0']],
  ['delivery', 'Smoked paprika', 1, 'jar', 'k-paprika', ['lagman:2']],
  ['delivery', 'Frozen pelmeni', 2, 'packs', 'k-pelmeni', ['pelmeni:0']],
  ['delivery', 'Burger buns', 1, 'pack', null, ['burgers:4']],
  ['delivery', 'Dry yeast', 3, 'sachets', null, ['pizza:6']],
  ['delivery', 'Lagman noodles, fresh', 500, 'g', null, ['lagman:2']],
  ['delivery', 'Tomato passata', 2, 'bottles', null, ['pizza:6', 'lagman:2']],
  ['delivery', 'Kidney beans, canned', 2, 'cans', null, ['lagman:2', 'borscht:5']],
  ['delivery', 'Pumpkin seeds', 200, 'g', null, ['cottage:3', 'cottage:6']],
  ['delivery', 'Walnuts', 150, 'g', null, ['oats:0', 'oats:4']],
  ['delivery', 'Parmesan, in a wedge', 150, 'g', null, ['pizza:6']],
  ['delivery', 'Pickled gherkins', 1, 'jar', null, ['burgers:4']],

  ['topup', 'Sour cream, 20%', 2, 'tubs', 'k-sourcream', ['stroganoff:2', 'syrniki:1', 'borscht:5']],
  ['topup', 'Eggs', 1, 'box of 10', 'k-eggs', ['omelette:2', 'omelette:5', 'cutlets:3']],
  ['topup', 'Fresh berries', 2, 'punnets', 'k-berries', ['syrniki:1', 'cottage:3', 'cottage:6']],
  ['topup', 'Red cabbage', 1, 'head', null, ['burgers:4']],
  ['topup', 'Cucumbers', 4, 'pcs', null, ['pelmeni:0']],
  ['topup', 'Lettuce', 2, 'heads', null, ['pizza:6', 'burgers:4']],
];

const DONE_AT_START = new Set([0, 1, 5, 28, 29]);

export function buildShopping() {
  return SHOP.map(([list, name, qty, unit, stock, needs], i) => ({
    id: `s-${i + 1}`, list, name, qty, unit, stock, done: DONE_AT_START.has(i),
    needs: needs.map((n) => {
      const [dish, day] = n.split(':');
      return { dish, day: Number(day) };
    }),
  }));
}

// ---- stock

export const LEVELS = [
  { id: 'none', label: 'None' },
  { id: 'almost-none', label: 'Almost none' },
  { id: 'little', label: 'Little' },
  { id: 'some', label: 'Some' },
  { id: 'plenty', label: 'Plenty' },
];

export const STANDINGS = [
  { id: 'enough', label: 'Enough' },
  { id: 'buy-more', label: 'Buy more' },
  { id: 'might-run-short', label: 'Might run short' },
  { id: 'not-in-plan', label: 'Not in plan' },
];

// need: how many the plan uses (countable) or the lowest level that covers it (levels); none: unused.
const C = (id, name, place, unit, count, need, useSoon = false) => ({ id, name, place, kind: 'count', unit, count, need, useSoon });
const L = (id, name, place, level, need, useSoon = false) => ({ id, name, place, kind: 'level', level, need, useSoon });

export function buildStock() {
  return [
    C('k-milk', 'Milk', 'fridge', 'cartons', 2, 1),
    C('k-yoghurt', 'Yoghurt', 'fridge', 'tubs', 3, 2, true),
    C('k-sourcream', 'Sour cream', 'fridge', 'tubs', 1, 2),
    C('k-cottage', 'Cottage cheese', 'fridge', 'packs', 2, 2),
    C('k-eggs', 'Eggs', 'fridge', 'boxes', 1, 2),
    C('k-butter', 'Butter', 'fridge', 'packs', 1, 1),
    C('k-cheese', 'Hard cheese', 'fridge', 'blocks', 1, 1),
    C('k-mozzarella', 'Mozzarella', 'fridge', 'balls', 0, 2),
    C('k-mince', 'Minced beef', 'fridge', 'packs', 0, 2),
    C('k-chicken', 'Chicken breast', 'fridge', 'packs', 0, 2),
    C('k-mushrooms', 'Chestnut mushrooms', 'fridge', 'tubs', 0, 2),
    C('k-lemons', 'Lemons', 'fridge', 'pieces', 3, 1),
    C('k-cabbage', 'White cabbage', 'fridge', 'heads', 1, 1, true),
    C('k-spinach', 'Fresh spinach', 'fridge', 'bags', 1, 1, true),
    C('k-berries', 'Fresh berries', 'fridge', 'punnets', 1, 2, true),
    C('k-kefir', 'Kefir', 'fridge', 'cartons', 1, 0),

    C('k-beef', 'Beef, braising cut', 'freezer', 'packs', 0, 1),
    C('k-pelmeni', 'Frozen pelmeni', 'freezer', 'packs', 1, 2),
    C('k-peas', 'Frozen peas', 'freezer', 'bags', 2, 1),
    C('k-fberries', 'Frozen berries', 'freezer', 'bags', 1, 0),
    C('k-fish', 'Fish fillets', 'freezer', 'packs', 2, 0),
    C('k-icecream', 'Ice cream', 'freezer', 'tubs', 1, 0),

    L('k-rice', 'Long-grain rice', 'pantry', 'little', 'some'),
    L('k-buckwheat', 'Buckwheat', 'pantry', 'plenty', 'some'),
    L('k-oats', 'Rolled oats', 'pantry', 'some', 'some'),
    L('k-flour', 'Wheat flour', 'pantry', 'plenty', 'some'),
    L('k-lentils', 'Red lentils', 'pantry', 'some', 'some'),
    L('k-noodles', 'Egg noodles', 'pantry', 'little', 'some'),
    L('k-chickpeas', 'Dried chickpeas', 'pantry', 'none', 'some'),
    L('k-sunoil', 'Sunflower oil', 'pantry', 'plenty', 'little'),
    L('k-oliveoil', 'Olive oil', 'pantry', 'some', 'little'),
    L('k-sugar', 'Sugar', 'pantry', 'some', null),
    L('k-salt', 'Salt', 'pantry', 'plenty', 'little'),
    L('k-cumin', 'Ground cumin', 'pantry', 'plenty', 'little'),
    L('k-pepper', 'Black pepper', 'pantry', 'some', 'little'),
    L('k-paprika', 'Smoked paprika', 'pantry', 'almost-none', 'little'),
    C('k-tomatopaste', 'Tomato paste', 'pantry', 'jars', 1, 1),
    C('k-tomatoes', 'Canned tomatoes', 'pantry', 'cans', 2, 2),
    C('k-rye', 'Rye bread', 'pantry', 'loaves', 1, 1, true),
    C('k-honey', 'Honey', 'pantry', 'jars', 1, 0),
  ];
}

const levelIndex = (id) => LEVELS.findIndex((l) => l.id === id);

export function standingOf(item) {
  if (item.need == null || item.need === 0) return 'not-in-plan';
  if (item.kind === 'count') {
    if (item.count >= item.need) return 'enough';
    return item.count > 0 ? 'might-run-short' : 'buy-more';
  }
  const gap = levelIndex(item.need) - levelIndex(item.level);
  if (gap <= 0) return 'enough';
  return gap === 1 ? 'might-run-short' : 'buy-more';
}

// ---- vitamins and minerals, as a percent of a day's need

// [key, label, unit, a day's need in that unit, food %]. The needs are the EU label reference values;
// EPA and DHA, potassium and sodium use the general advice for adults.
const NUTRIENTS = [
  ['vitaminA', 'Vitamin A', 'µg', 800, 70],
  ['vitaminC', 'Vitamin C', 'mg', 80, 85],
  ['vitaminD', 'Vitamin D', 'µg', 5, 22],
  ['vitaminE', 'Vitamin E', 'mg', 12, 55],
  ['vitaminK', 'Vitamin K', 'µg', 75, 130],
  ['vitaminB1', 'Vitamin B1', 'mg', 1.1, 75],
  ['vitaminB2', 'Vitamin B2', 'mg', 1.4, 95],
  ['vitaminB3', 'Vitamin B3', 'mg', 16, 85],
  ['vitaminB6', 'Vitamin B6', 'mg', 1.4, 90],
  ['folate', 'Folate', 'µg', 200, 65],
  ['vitaminB12', 'Vitamin B12', 'µg', 2.5, 115],
  ['calcium', 'Calcium', 'mg', 800, 75],
  ['iron', 'Iron', 'mg', 14, 80],
  ['magnesium', 'Magnesium', 'mg', 375, 65],
  ['potassium', 'Potassium', 'mg', 2000, 70],
  ['zinc', 'Zinc', 'mg', 10, 90],
  ['selenium', 'Selenium', 'µg', 55, 85],
  ['iodine', 'Iodine', 'µg', 150, 60],
  ['sodium', 'Sodium', 'mg', 2000, 95],
  ['biotin', 'Biotin', 'µg', 50, 80],
  ['pantothenicAcid', 'Pantothenic acid', 'mg', 6, 85],
  ['phosphorus', 'Phosphorus', 'mg', 700, 140],
  ['copper', 'Copper', 'mg', 1, 110],
  ['manganese', 'Manganese', 'mg', 2, 120],
  ['chromium', 'Chromium', 'µg', 40, 75],
  ['molybdenum', 'Molybdenum', 'µg', 50, 130],
  ['omega3', 'EPA + DHA', 'mg', 250, 45],
];

export const nutrients = NUTRIENTS.map(([key, label, unit, need]) => ({ key, label, unit, need }));

// Food varies by day in a fixed way, between 85% and 115% of its base.
export function vitaminsForDay(dayIndex) {
  return NUTRIENTS.map(([key, label, , need, food], n) => {
    const wobble = ((dayIndex * 7 + n * 13) % 11) / 10;
    return { key, label, need, food: Math.round(food * (0.85 + 0.3 * wobble)) };
  });
}
