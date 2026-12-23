package planner

import (
	"context"
	"encoding/json"
	"math/big"
	"strings"

	"github.com/nzatsepina/nutrition/internal/amount"
)

// forever is past every date there is.
const forever = "9999-12-31"

// ingredientNeed is what one meal asks of one ingredient, scaled to the household.
type ingredientNeed struct {
	date, dishID, dishName string
	name, text             string          // as the dish has them
	q                      amount.Quantity // says the kind of unit; share says how much
	share                  *big.Rat        // thousandths of the base unit, when numbered
	numbered               bool
}

// plannedNeeds gives the needs of the meals from one date to another, in date and dish name order.
func plannedNeeds(ctx context.Context, t *transaction, from, to string) ([]ingredientNeed, error) {
	var members int
	if err := t.QueryRowContext(ctx, "SELECT count(*) FROM person").Scan(&members); err != nil {
		return nil, err
	}
	rows, err := t.QueryContext(ctx, `SELECT m.date, d.id, d.name, coalesce(d.serves, 0), d.ingredients
		FROM meal m JOIN dish d ON d.id = m.dish_id WHERE m.date BETWEEN ? AND ? ORDER BY m.date, d.name, d.id`, from, to)
	if err != nil {
		return nil, err
	}
	defer func() { _ = rows.Close() }()
	var needs []ingredientNeed
	for rows.Next() {
		var n ingredientNeed
		var serves int
		var raw string
		if err := rows.Scan(&n.date, &n.dishID, &n.dishName, &serves, &raw); err != nil {
			return nil, err
		}
		var ingredients []Ingredient
		if err := json.Unmarshal([]byte(raw), &ingredients); err != nil {
			return nil, err
		}
		for _, in := range ingredients {
			n.name, n.text = tidy(in.Name), tidy(in.Amount)
			n.q, n.numbered = amount.Read(in.Amount)
			if n.share, n.numbered = amount.Exact(in.Amount); n.numbered && serves > 0 {
				n.share.Mul(n.share, big.NewRat(int64(members), int64(serves)))
			}
			if n.name != "" && (!n.numbered || n.share.Sign() > 0) {
				needs = append(needs, n)
			}
		}
	}
	return needs, rows.Err()
}

// nearest rounds thousandths to the nearest multiple of step, halves up, and holds them at the
// largest amount there is.
func nearest(r *big.Rat, step int64) int64 {
	twice := new(big.Int).Lsh(r.Denom(), 1)
	twice.Mul(twice, big.NewInt(step))
	n := new(big.Int).Lsh(r.Num(), 1)
	n.Add(n, new(big.Int).Mul(r.Denom(), big.NewInt(step)))
	n.Div(n, twice).Mul(n, big.NewInt(step))
	if n.Cmp(big.NewInt(mostHeld)) > 0 {
		return mostHeld
	}
	return n.Int64()
}

func tidy(text string) string { return strings.Join(strings.Fields(text), " ") }

// rowKey names a row of the list: one ingredient in one kind of unit. All amounts without a
// number share a row.
func rowKey(name string, q amount.Quantity, numbered bool) string {
	family, word := amount.Other, ""
	if numbered {
		family = q.Family
		if family == amount.Other {
			word = amount.Singular(q.Unit)
		}
	}
	return family + ":" + word + ":" + amount.Key(name)
}
