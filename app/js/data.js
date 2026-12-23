// What the screens and the store need to know whatever the household holds.

export const WEEKDAYS = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'];
export const WEEKDAYS_SHORT = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];

export const goalOptions = {
  sex: ['female', 'male'],
  activity: ['Mostly sitting', 'Lightly active', 'Moderately active', 'Very active', 'Extremely active'],
  aim: ['lose', 'maintain', 'gain'],
  pace: [0.25, 0.5],
};

export const LEVELS = [
  { id: 'none', label: 'None' },
  { id: 'almost-none', label: 'Almost none' },
  { id: 'little', label: 'Little' },
  { id: 'some', label: 'Some' },
  { id: 'plenty', label: 'Plenty' },
];

const levelIndex = (id) => LEVELS.findIndex((l) => l.id === id);

// How a kitchen item stands against its need, for a change not yet answered. The server's word is
// kept where the need is shown with a unit, which only the server can compare.
export function standingOf(item) {
  if (item.need == null) return 'not-in-plan';
  if (item.kind === 'count') {
    const need = Number(item.need);
    if (Number.isNaN(need)) return item.standing;
    if (need === 0) return 'not-in-plan';
    if (item.amount >= need) return 'enough';
    return item.amount > 0 ? 'might-run-short' : 'buy-more';
  }
  const gap = levelIndex(item.need) - levelIndex(item.level);
  if (gap <= 0) return 'enough';
  return gap === 1 ? 'might-run-short' : 'buy-more';
}

// ---- vitamins and minerals

// [key, label, unit, a day's need in that unit]. The needs are the EU label reference values;
// EPA and DHA, potassium and sodium use the general advice for adults.
const NUTRIENTS = [
  ['vitaminA', 'Vitamin A', 'µg', 800],
  ['vitaminC', 'Vitamin C', 'mg', 80],
  ['vitaminD', 'Vitamin D', 'µg', 5],
  ['vitaminE', 'Vitamin E', 'mg', 12],
  ['vitaminK', 'Vitamin K', 'µg', 75],
  ['vitaminB1', 'Vitamin B1', 'mg', 1.1],
  ['vitaminB2', 'Vitamin B2', 'mg', 1.4],
  ['vitaminB3', 'Vitamin B3', 'mg', 16],
  ['vitaminB6', 'Vitamin B6', 'mg', 1.4],
  ['folate', 'Folate', 'µg', 200],
  ['vitaminB12', 'Vitamin B12', 'µg', 2.5],
  ['calcium', 'Calcium', 'mg', 800],
  ['iron', 'Iron', 'mg', 14],
  ['magnesium', 'Magnesium', 'mg', 375],
  ['potassium', 'Potassium', 'mg', 2000],
  ['zinc', 'Zinc', 'mg', 10],
  ['selenium', 'Selenium', 'µg', 55],
  ['iodine', 'Iodine', 'µg', 150],
  ['sodium', 'Sodium', 'mg', 2000],
  ['biotin', 'Biotin', 'µg', 50],
  ['pantothenicAcid', 'Pantothenic acid', 'mg', 6],
  ['phosphorus', 'Phosphorus', 'mg', 700],
  ['copper', 'Copper', 'mg', 1],
  ['manganese', 'Manganese', 'mg', 2],
  ['chromium', 'Chromium', 'µg', 40],
  ['molybdenum', 'Molybdenum', 'µg', 50],
  ['omega3', 'EPA + DHA', 'mg', 250],
];

export const nutrients = NUTRIENTS.map(([key, label, unit, need]) => ({ key, label, unit, need }));
