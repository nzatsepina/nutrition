package planner

import "context"

// closedKeptDays is how long a closed purchase is remembered, so that unticking it can be told
// it is too late.
const closedKeptDays = 30

// Settle takes account of the days that have passed. The program calls it at the household's
// midnight, so that open screens learn of the new day.
func (p *Planner) Settle(ctx context.Context) error {
	_, err := p.transact(ctx, func(*transaction) (bool, error) { return false, nil })
	return err
}

// settle closes the days that have passed. It runs at the start of every read and write
// transaction, before any person is the actor, and reports whether a day was closed. The kitchen is
// left as it is: what was planned is not known to have been eaten.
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
