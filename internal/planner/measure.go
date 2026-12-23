package planner

import (
	"iter"
	"math/big"
	"regexp"
	"slices"
	"strings"

	"github.com/nzatsepina/nutrition/internal/amount"
)

// spoonfuls are the measures a cook fills, in ml.
var spoonfuls = map[string]int64{"cup": 250, "tbsp": 15, "tsp": 5}

// known says by the end of a food's name whether it is bought by weight or by volume: the grams in
// a litre of it, as amount.Key writes the name, or 0 for a liquid. The grams are those of the
// heaviest usual kind, such as steel-cut oats, so that enough is bought.
var known = map[string]int64{
	"flour": 670, "sugar": 950, "salt": 1380, "honey": 1450, "butter": 1000, "rice": 850, "oat": 700,
	"peanut butter": 1150, "almond butter": 1150, "cashew butter": 1150, "hazelnut butter": 1150, "nut butter": 1150,
	"walnut butter": 1150, "pecan butter": 1150, "pistachio butter": 1150, "macadamia butter": 1150,
	"paste": 1350, "guava paste": 1700,
	"oil": 0, "milk": 0, "water": 0, "cream": 0, "vinegar": 0, "stock": 0, "broth": 0, "sauce": 0, "juice": 0,
}

// kept says where a food is kept, by the end of its name as amount.Key writes it. The foods of known
// that are not here are kept in the pantry.
var kept = byPlace(map[string][]string{
	PlaceFridge: append([]string{
		"milk", "buttermilk", "kefir", "yoghurt", "yogurt", "cream", "crème fraîche", "butter", "cheese", "cheddar", "feta",
		"mozzarella", "parmesan", "egg", "tofu",
		"meat", "beef", "pork", "lamb", "veal", "chicken", "turkey", "duck", "mince", "breast", "thigh", "drumstick", "fillet",
		"steak", "chop", "bacon", "ham", "sausage", "fish", "salmon", "cod", "trout", "prawn", "shrimp",
		"salad", "salad leaf", "lettuce", "rocket", "spinach", "green bean", "parsley", "coriander", "basil", "dill", "mint", "chive",
	}, vegetables...),
	PlaceFreezer: {"ice cream"},
	PlacePantry: {
		"coconut milk", "coconut cream", "condensed milk", "evaporated milk", "cocoa butter",
		"pasta", "spaghetti", "noodle", "couscous", "bulgur", "quinoa", "buckwheat", "lentil", "bean", "chickpea", "breadcrumb",
		"cornflour", "starch", "powder", "baking soda", "yeast", "cocoa", "chocolate", "nut", "walnut", "almond", "raisin", "seed",
		"stock cube", "passata", "ketchup", "mustard", "jam", "syrup",
		"spice", "black pepper", "white pepper", "ground red pepper", "crushed red pepper", "ground fennel", "peppercorn", "cumin", "paprika", "cinnamon", "turmeric", "nutmeg", "oregano",
		"ground coriander", "ground ginger", "bay leaf",
	},
})

// vegetables are kept in the fridge, unless pickled or roasted into a jar.
var vegetables = []string{
	"broccoli", "cauliflower", "cabbage", "brussel sprout", "kale", "chard", "pak choi", "celery", "celeriac", "leek",
	"fennel", "asparagus", "carrot", "parsnip", "beetroot", "radish", "cucumber", "courgette", "zucchini", "aubergine",
	"eggplant", "mushroom", "bell pepper", "red pepper", "green pepper", "yellow pepper", "orange pepper",
}

// keptAs says it by one word anywhere in the name or the unit, whatever the food.
var keptAs = byPlace(map[string][]string{
	PlaceFreezer: {"frozen"},
	PlacePantry:  {"tin", "tinned", "can", "canned", "dried"},
	PlaceFridge:  {"fresh"},
})

func byPlace(words map[string][]string) map[string]string {
	places := map[string]string{}
	for place, list := range words {
		for _, word := range list {
			places[word] = place
		}
	}
	return places
}

// placeOf is where a food bought in a unit is kept, and empty where its name does not say.
func placeOf(name, unit string) string {
	words := wordPattern.FindAllString(amount.Key(name+" "+unit), -1)
	for _, word := range words {
		if place, ok := keptAs[word]; ok {
			return place
		}
	}
	jarred := slices.Contains(words, "pickled") || slices.Contains(words, "roasted")
	for end := range endings(name) {
		if jarred && slices.Contains(vegetables, end) {
			return PlacePantry
		}
		if place, ok := kept[end]; ok {
			return place
		}
		if _, ok := known[end]; ok {
			return PlacePantry
		}
	}
	// The plural is the vegetable, which amount.Key cannot tell from the spice.
	if strings.HasSuffix(strings.TrimSpace(food(strings.ToLower(name))), "peppers") {
		if jarred {
			return PlacePantry
		}
		return PlaceFridge
	}
	return ""
}

// food is a name without what follows a comma or a bracket, which is not the food.
func food(name string) string {
	if end := strings.IndexAny(name, ",("); end >= 0 {
		return name[:end]
	}
	return name
}

// endings gives what a food's name ends in, the whole of it first and its last word last, as
// amount.Key writes it.
func endings(name string) iter.Seq[string] {
	name = food(amount.Key(name))
	return func(yield func(string) bool) {
		for name := strings.TrimSpace(name); name != ""; _, name, _ = strings.Cut(name, " ") {
			if !yield(name) {
				return
			}
		}
	}
}

var wordPattern = regexp.MustCompile(`\pL+`)

var firstWord = regexp.MustCompile(`^\pL*`)

// measure reads an amount of a food: as rounded up, exactly, and whether it has a number at all.
func measure(name, text string) (amount.Quantity, *big.Rat, bool) {
	q, ok := amount.Read(text)
	if !ok {
		return q, nil, false
	}
	exact, _ := amount.Exact(text)
	q, exact = inBase(name, q, exact)
	return q, exact, true
}

// inBase turns cups and spoons of a known food into g or ml, and leaves anything else.
func inBase(name string, q amount.Quantity, exact *big.Rat) (amount.Quantity, *big.Rat) {
	ml, spooned := spoonfuls[amount.Singular(firstWord.FindString(q.Unit))]
	if q.Family != amount.Other || !spooned {
		return q, exact
	}
	for end := range endings(name) {
		grams, ok := known[end]
		if !ok {
			continue
		}
		unit := "g"
		if grams == 0 {
			unit, grams = "ml", 1000
		}
		exact = new(big.Rat).Mul(exact, big.NewRat(ml*grams, 1000))
		return inUnit(nearest(exact, 1), unit), exact
	}
	return q, exact
}

// pack is the least of the usual sizes that holds a quantity: whole ones where it is not in g or ml.
func pack(q amount.Quantity) amount.Quantity {
	switch q.Family {
	case amount.Mass, amount.Volume:
		for _, size := range []int64{0, 10, 25, 50, 100, 250, 500, 750, 1000} {
			if q.Milli <= size*1000 {
				q.Milli = size * 1000
				return q
			}
		}
		q.Milli = (q.Milli + 499_999) / 500_000 * 500_000
	default:
		q.Milli = (q.Milli + 999) / 1000 * 1000
	}
	return q
}
