package planner

import (
	"cmp"
	"context"
	"crypto/rand"
	"slices"
	"strings"

	"github.com/nzatsepina/nutrition/internal/amount"
)

// stock is a kitchen item.
type stock struct {
	id, name, place, kind, unit string
	useSoon, removed            bool
	milli                       int64  // of g, ml, a piece or the unit
	bought                      int64  // of milli, what ticks put there since a person last typed it
	level                       string // as a person set it
	ticked                      string // the keys of the rows whose ticks make it plenty, one on each line
	byTick                      bool   // made by a tick and not edited since

	key string // of the name
	row string // the key of the row it is counted for, empty for an item kept by level
}

// something reports whether an amount is worth counting: under a hundredth is not, as meals eaten
// one by one leave such traces.
func something(milli int64) bool { return milli >= 10 }

// inUnit is an amount in thousandths of the unit's base unit.
func inUnit(milli int64, unit string) amount.Quantity {
	q, _ := amount.Read("1 " + unit)
	q.Milli = milli
	return q
}

// perUnit is how many thousandths of the base unit make one of the unit, and false for a text
// that cannot be a unit.
func perUnit(unit string) (int64, bool) {
	q, ok := amount.Read("1 " + unit)
	if !ok || q.Unit != unit || q.Milli%1000 != 0 {
		return 1000, false
	}
	return q.Milli, true
}

func (s stock) tickedFor(row string) bool { return slices.Contains(strings.Split(s.ticked, "\n"), row) }

func (s stock) shownLevel() string {
	if s.ticked != "" {
		return LevelPlenty
	}
	return s.level
}

// inKitchen are the items that have not been removed.
const inKitchen = "removed_at IS NULL"

// readStock gives kitchen items, oldest first: where one name has several, the oldest answers.
func readStock(ctx context.Context, t *transaction, where string, args ...any) ([]stock, error) {
	rows, err := t.QueryContext(ctx, `SELECT id, name, place, use_soon, kind, coalesce(amount, 0), unit,
		coalesce(level, ''), bought, ticked_rows, by_tick, removed_at IS NOT NULL
		FROM kitchen WHERE `+where+" ORDER BY rowid", args...)
	if err != nil {
		return nil, err
	}
	defer func() { _ = rows.Close() }()
	var all []stock
	for rows.Next() {
		var s stock
		if err := rows.Scan(&s.id, &s.name, &s.place, &s.useSoon, &s.kind, &s.milli, &s.unit, &s.level,
			&s.bought, &s.ticked, &s.byTick, &s.removed); err != nil {
			return nil, err
		}
		s.key = amount.Key(s.name)
		if s.kind == KindCount {
			s.row = rowKey(s.name, inUnit(s.milli, s.unit), true)
		}
		all = append(all, s)
	}
	return all, rows.Err()
}

// saveStock writes an item, new or not.
func saveStock(ctx context.Context, t *transaction, s stock) error {
	var counted, level any
	if s.kind == KindCount {
		counted = s.milli
	} else {
		level = s.level
	}
	_, err := t.ExecContext(ctx, `INSERT INTO kitchen
		(id, name, place, use_soon, kind, amount, unit, level, bought, ticked_rows, by_tick)
		VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT (id) DO UPDATE SET name = excluded.name,
		place = excluded.place, use_soon = excluded.use_soon, kind = excluded.kind, amount = excluded.amount,
		unit = excluded.unit, level = excluded.level, bought = excluded.bought,
		ticked_rows = excluded.ticked_rows, by_tick = excluded.by_tick`,
		s.id, s.name, s.place, s.useSoon, s.kind, counted, s.unit, level, s.bought, s.ticked, s.byTick)
	return err
}

var levels = []string{LevelNone, LevelAlmostNone, LevelLittle, LevelSome, LevelPlenty}

// short is what the kitchen lacks of a row's need, in thousandths; without a number, 1 when it
// lacks it. Only items counted in the row's own unit can be taken off. Where there is none, a
// person's word covers all of it, but never what a tick of another row put there.
func (s shopping) short(r *shopRow) int64 {
	if len(r.needs) == 0 {
		return 0
	}
	short, counted, covered := int64(1), false, false
	if r.numbered {
		short = r.quantity.Milli
	}
	for _, k := range s.kitchen {
		switch {
		case k.key != amount.Key(r.name):
		case k.row == r.key:
			counted = true
			if something(k.milli) {
				short -= k.milli
			}
		case k.kind == KindLevel:
			covered = covered || k.tickedFor(r.key) || k.level == LevelSome || k.level == LevelPlenty
		default:
			covered = covered || something(s.spare[k.row])
		}
	}
	if counted && !something(short) || !counted && covered {
		return 0
	}
	return short
}

// stockUp puts what a tick bought into the kitchen, and notes on the purchase what that changed.
// Less than the whole of what the row asked is always counted: a level would hide the rest.
func stockUp(ctx context.Context, t *transaction, kitchen []stock, r *shopRow, p *purchase, whole bool) error {
	var into *stock
	for i := range kitchen {
		k := &kitchen[i]
		switch {
		case k.key != amount.Key(r.name):
		case r.numbered && k.row == r.key:
			if into == nil || into.kind == KindLevel {
				into = k
			}
		case k.kind == KindLevel && (!r.numbered || whole && !k.byTick):
			into = cmp.Or(into, k)
		}
	}
	if into == nil {
		p.madeItem = true
		into = &stock{id: rand.Text(), name: r.name, place: PlacePantry, kind: KindLevel, level: LevelNone, byTick: true}
		if p.list == ListMarket || p.list == ListTopUp {
			into.place = PlaceFridge
		}
		if r.numbered {
			into.kind, into.unit = KindCount, p.unit.String
		}
	}
	p.item = into.id
	if into.kind == KindCount {
		p.kitchenAdded.Int64, p.kitchenAdded.Valid = min(p.amount, mostHeld-into.milli), true
		into.milli += p.kitchenAdded.Int64
		into.bought += p.kitchenAdded.Int64
	} else if !into.tickedFor(r.key) {
		p.tickedRow = true
		into.ticked = strings.TrimPrefix(into.ticked+"\n"+r.key, "\n")
	}
	return saveStock(ctx, t, *into)
}

// putBack undoes one purchase from its own record.
func putBack(ctx context.Context, t *transaction, p purchase) error {
	if _, err := t.ExecContext(ctx, "DELETE FROM purchase WHERE id = ?", p.id); err != nil {
		return err
	}
	if _, err := t.ExecContext(ctx, "UPDATE added_item SET to_buy = min(to_buy + ?, ?) WHERE row_key = ?",
		p.toAdded, mostHeld, p.row); err != nil {
		return err
	}
	// Taken from a removed item too: brought back, it must not hold what was never bought.
	items, err := readStock(ctx, t, "id = ?", p.item)
	if err != nil || len(items) == 0 {
		return err
	}
	s := items[0]
	switch {
	case p.kitchenAdded.Valid && s.kind == KindCount && amount.Comparable(inUnit(0, p.unit.String), inUnit(0, s.unit)):
		s.milli = max(s.milli-p.kitchenAdded.Int64, 0)
		s.bought = max(s.bought-p.kitchenAdded.Int64, 0)
	case p.tickedRow && s.kind == KindLevel:
		s.ticked = strings.Join(slices.DeleteFunc(strings.Split(s.ticked, "\n"),
			func(row string) bool { return row == p.row }), "\n")
	}
	if p.madeItem && s.byTick && !s.removed && !something(s.milli) && s.ticked == "" {
		_, err := t.ExecContext(ctx, "DELETE FROM kitchen WHERE id = ?", s.id)
		return err
	}
	return saveStock(ctx, t, s)
}
