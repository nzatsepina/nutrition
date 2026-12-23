package planner

import (
	"context"
	"database/sql"
	"errors"
	"math/big"

	"github.com/nzatsepina/nutrition/internal/amount"
)

// closedKeptDays is how long a closed purchase is remembered, so that unticking it can be told
// it is too late.
const closedKeptDays = 30

// Settle takes account of the days that have passed. The program calls it at the household's
// midnight, so that open screens learn of the new day.
func (p *Planner) Settle(ctx context.Context) error {
	_, err := p.transact(ctx, func(*transaction) (bool, error) { return false, nil })
	return err
}

// settle takes out of the kitchen what the meals of days now past needed. It runs at the start of
// every read and write transaction, before any person is the actor, and reports whether it changed
// anything.
func settle(ctx context.Context, t *transaction) (bool, error) {
	var settled string
	if err := t.QueryRowContext(ctx, "SELECT settled_through FROM household").Scan(&settled); err != nil {
		return false, err
	}
	yesterday := addDays(t.today, -1)
	// Empty until somebody joins, and never moved back.
	if settled == "" || settled >= yesterday {
		return false, nil
	}
	if err := eat(ctx, t, addDays(settled, 1), yesterday); err != nil {
		return false, err
	}
	if err := closeAdditions(ctx, t, settled, yesterday); err != nil {
		return false, err
	}
	if _, err := t.ExecContext(ctx, "DELETE FROM purchase WHERE last_needed <= ?",
		addDays(yesterday, -closedKeptDays)); err != nil {
		return false, err
	}
	_, err := t.ExecContext(ctx, "UPDATE household SET settled_through = ?", yesterday)
	return true, err
}

// eat takes the needs of the days from the counted items that compare, never below zero.
func eat(ctx context.Context, t *transaction, first, last string) error {
	needs, err := plannedNeeds(ctx, t, first, forever)
	if err != nil {
		return err
	}
	kitchen, err := readStock(ctx, t)
	if err != nil {
		return err
	}
	// What is eaten of a row is what the list asked for it before less what it asks after, so
	// that what was bought for it lasts exactly as long, however many days are settled at once.
	type row struct {
		need       ingredientNeed
		all, later big.Rat
	}
	rows := map[string]*row{}
	for _, n := range needs {
		if !n.numbered {
			continue
		}
		key := rowKey(n.name, n.q, true)
		r := rows[key]
		if r == nil {
			r = &row{need: n}
			rows[key] = r
		}
		r.all.Add(&r.all, n.share)
		if n.date > last {
			r.later.Add(&r.later, n.share)
		}
	}
	for _, r := range rows {
		left := r.need.q
		left.Milli = whole(&r.all) - whole(&r.later)
		for i := range kitchen {
			s := &kitchen[i]
			if s.key != amount.Key(r.need.name) || s.kind != KindCount || !amount.Comparable(left, s.quantity()) {
				continue
			}
			taken := min(left.Milli, s.milli)
			if taken == 0 {
				continue
			}
			s.milli -= taken
			left.Milli -= taken
			if !atHome(s.milli) {
				s.milli = 0
			}
			if _, err := t.ExecContext(ctx, "UPDATE kitchen SET amount = ? WHERE id = ?", s.milli, s.id); err != nil {
				return err
			}
		}
	}
	return nil
}

// whole drops what is under a thousandth, and holds the rest at the largest amount there is.
func whole(milli *big.Rat) int64 {
	n := new(big.Int).Div(milli.Num(), milli.Denom())
	if n.Cmp(big.NewInt(mostHeld)) > 0 {
		return mostHeld
	}
	return n.Int64()
}

// closeAdditions takes off the added items what was bought by the purchases that close now.
func closeAdditions(ctx context.Context, t *transaction, settled, through string) error {
	closing, err := purchases(ctx, t, "last_needed > ? AND last_needed <= ?", settled, through)
	if err != nil {
		return err
	}
	for _, p := range closing {
		var a addition
		err := t.QueryRowContext(ctx, "SELECT name, amount, unit FROM added_item WHERE row_key = ?", p.row).
			Scan(&a.name, &a.amount, &a.unit)
		if errors.Is(err, sql.ErrNoRows) {
			continue
		}
		if err != nil {
			return err
		}
		left, numbered := joined(a.amount, a.unit)
		if bought, ok := p.quantity(); ok && numbered {
			left, _ = amount.Sub(left, bought)
		} else {
			left.Milli = 0
		}
		if left.Milli == 0 {
			_, err = t.ExecContext(ctx, "DELETE FROM added_item WHERE row_key = ?", p.row)
		} else {
			number, unit := exact(left)
			_, err = t.ExecContext(ctx, "UPDATE added_item SET amount = ?, unit = ? WHERE row_key = ?",
				number, unit, p.row)
		}
		if err != nil {
			return err
		}
	}
	return nil
}
