package planner

import (
	"math/big"
	"regexp"
	"strings"

	"github.com/nzatsepina/nutrition/internal/amount"
)

// spoonfuls are the measures a cook fills, in ml.
var spoonfuls = map[string]int64{"cup": 250, "tbsp": 15, "tablespoon": 15, "tsp": 5, "teaspoon": 5}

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
	name = amount.Key(name)
	if end := strings.IndexAny(name, ",("); end >= 0 {
		name = name[:end]
	}
	for name = strings.TrimSpace(name); name != ""; _, name, _ = strings.Cut(name, " ") {
		grams, ok := known[name]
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

// pack is the least of the usual sizes that holds a quantity. A unit that is a word is a size of
// its own.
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
	case amount.Pieces:
		q.Milli = (q.Milli + 999) / 1000 * 1000
	}
	return q
}
