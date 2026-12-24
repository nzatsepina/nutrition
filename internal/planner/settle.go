package planner

import (
	"context"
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
	// An added item goes with the last of what was bought for it.
	if _, err := t.ExecContext(ctx, `DELETE FROM added_item WHERE to_buy = 0 AND NOT EXISTS (SELECT 1 FROM purchase
		WHERE purchase.row_key = added_item.row_key AND to_added > 0 AND last_needed > ?)`, yesterday); err != nil {
		return false, err
	}
	if _, err := t.ExecContext(ctx, "DELETE FROM purchase WHERE last_needed <= ?",
		addDays(yesterday, -closedKeptDays)); err != nil {
		return false, err
	}
	_, err := t.ExecContext(ctx, "UPDATE household SET settled_through = ?", yesterday)
	return true, err
}

// eat takes the needs of the days from the counted items that compare, then from what ticks bought
// into items kept by level, never below zero.
func eat(ctx context.Context, t *transaction, first, last string) error {
	needs, err := plannedNeeds(ctx, t, first, forever)
	if err != nil {
		return err
	}
	kitchen, err := readStock(ctx, t, inKitchen)
	if err != nil {
		return err
	}
	// What is eaten of a row is what the list asked for it before less what it asks after, so
	// that what was bought for it lasts exactly as long, however many days are settled at once.
	type row struct {
		name       string // its key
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
			r = &row{name: amount.Key(n.name)}
			rows[key] = r
		}
		r.all.Add(&r.all, n.share)
		if n.date > last {
			r.later.Add(&r.later, n.share)
		}
	}
	for key, r := range rows {
		left := whole(&r.all) - whole(&r.later)
		for i := range kitchen {
			s := &kitchen[i]
			if s.row != key {
				continue
			}
			taken := min(left, s.milli)
			if taken == 0 {
				continue
			}
			s.milli -= taken
			left -= taken
			if !something(s.milli) {
				s.milli = 0
			}
			s.bought = min(s.bought, s.milli)
			if err := saveStock(ctx, t, *s); err != nil {
				return err
			}
		}
		for i := range kitchen {
			s := &kitchen[i]
			if s.key != r.name {
				continue
			}
			ticked := s.tickedRows()
			of := ticked[key]
			taken := min(left, of.left)
			if taken == 0 {
				continue
			}
			left -= taken
			of.left -= taken
			if !something(of.left) {
				of.left = 0
			}
			ticked[key] = of
			s.setTickedRows(ticked)
			if err := saveStock(ctx, t, *s); err != nil {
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
