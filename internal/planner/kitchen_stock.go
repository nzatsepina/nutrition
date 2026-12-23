package planner

import (
	"cmp"
	"context"
	"crypto/rand"
	"database/sql"
	"errors"
	"strconv"

	"github.com/nzatsepina/nutrition/internal/amount"
)

// stock is a kitchen item that has not been removed.
type stock struct {
	id, name, key, place, kind, unit, level string
	useSoon                                 bool
	milli                                   int64 // of g, ml, a piece or the unit
	spare                                   int64 // what of it no need in its unit takes
	claimed                                 bool  // a need is in its unit
}

// atHome reports whether an amount is something: under a hundredth is not.
func atHome(milli int64) bool { return milli >= 10 }

// reserve sets aside what each numbered need takes of the items counted in its unit, so that only
// what is left covers a need in another.
func reserve(kitchen []stock, rows map[string]*shopRow) {
	for _, r := range rows {
		if len(r.needs) == 0 || !r.numbered {
			continue
		}
		left := r.quantity.Milli
		for i := range kitchen {
			s := &kitchen[i]
			if s.key == amount.Key(r.name) && s.kind == KindCount && amount.Comparable(r.quantity, s.quantity()) {
				taken := min(left, s.spare)
				s.claimed, s.spare, left = true, s.spare-taken, left-taken
			}
		}
	}
}

// quantity of a counted item.
func (s stock) quantity() amount.Quantity {
	q, _ := amount.Read("1 " + s.unit)
	q.Milli = s.milli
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

// inUnit writes thousandths of the base unit as a number of the unit, with nothing rounded away.
func inUnit(milli int64, unit string) string {
	per, _ := perUnit(unit)
	return strconv.FormatFloat(float64(milli)/float64(per), 'f', -1, 64)
}

// exact is a quantity as its number and unit, to be read back by joined.
func exact(q amount.Quantity) (number, unit string) {
	return inUnit(q.Milli, q.Unit), q.Unit
}

// readStock gives the kitchen, oldest item first: where one name has several, the oldest answers.
func readStock(ctx context.Context, t *transaction) ([]stock, error) {
	rows, err := t.QueryContext(ctx, `SELECT id, name, place, use_soon, kind, coalesce(amount, 0), unit,
		coalesce(level, '') FROM kitchen WHERE removed_at IS NULL ORDER BY rowid`)
	if err != nil {
		return nil, err
	}
	defer func() { _ = rows.Close() }()
	var all []stock
	for rows.Next() {
		var s stock
		if err := rows.Scan(&s.id, &s.name, &s.place, &s.useSoon, &s.kind, &s.milli, &s.unit, &s.level); err != nil {
			return nil, err
		}
		s.key, s.spare = amount.Key(s.name), s.milli
		all = append(all, s)
	}
	return all, rows.Err()
}

var levels = []string{LevelNone, LevelAlmostNone, LevelLittle, LevelSome, LevelPlenty}

// lacking is what the kitchen lacks of a need: the need less the counted items that compare, or
// all of it or nothing when none does. Less than a hundredth short is not short: meals eaten one
// by one leave the kitchen a trace under what the rest of them need.
func lacking(kitchen []stock, name string, need amount.Quantity, numbered bool) (short amount.Quantity, covered bool) {
	short = need
	compared, some := false, false
	for _, s := range kitchen {
		switch {
		case s.key != amount.Key(name):
		case s.kind == KindLevel:
			some = some || s.level == LevelSome || s.level == LevelPlenty
		case numbered && amount.Comparable(need, s.quantity()):
			compared = true
			if atHome(s.milli) {
				short, _ = amount.Sub(short, s.quantity())
			}
		default:
			some = some || atHome(s.spare)
		}
	}
	if compared && short.Milli >= 10 {
		return short, false
	}
	if compared || some {
		short.Milli = 0
		return short, true
	}
	return need, false
}

// stockUp puts a purchase into the kitchen and records on it exactly what that changed.
func stockUp(ctx context.Context, t *transaction, kitchen []stock, p *purchase, q amount.Quantity, numbered, short bool) error {
	var comparable, byLevel, empty *stock
	held := false
	for i := range kitchen {
		s := &kitchen[i]
		switch {
		case s.key != amount.Key(p.name):
		case s.kind == KindLevel:
			byLevel = cmp.Or(byLevel, s)
		case numbered && amount.Comparable(q, s.quantity()):
			comparable = cmp.Or(comparable, s)
		// An item a need counts in is not the place for a thing with no number.
		case !atHome(s.milli) && (numbered || !s.claimed):
			empty = cmp.Or(empty, s)
		default:
			held = true
		}
	}
	add := func(s *stock, milli int64) error {
		p.kitchenID = sql.NullString{String: s.id, Valid: true}
		sum, _ := amount.Add(s.quantity(), amount.Quantity{Milli: milli, Family: s.quantity().Family, Unit: s.unit})
		p.kitchenAdded = sql.NullInt64{Int64: sum.Milli - s.milli, Valid: true}
		_, err := t.ExecContext(ctx, "UPDATE kitchen SET amount = ? WHERE id = ?", sum.Milli, s.id)
		return err
	}
	switch {
	case comparable != nil:
		return add(comparable, q.Milli)
	case byLevel != nil:
		p.kitchenID = sql.NullString{String: byLevel.id, Valid: true}
		p.levelBefore = sql.NullString{String: byLevel.level, Valid: true}
		_, err := t.ExecContext(ctx, "UPDATE kitchen SET level = ? WHERE id = ?", LevelPlenty, byLevel.id)
		return err
	case empty != nil && numbered:
		return switchUnit(ctx, t, empty, p, q)
	case empty != nil:
		if f := empty.quantity().Family; f != amount.Mass && f != amount.Volume {
			one, _ := perUnit(empty.unit)
			return add(empty, one)
		}
		// One gram says nothing about what was bought.
		p.kitchenID = sql.NullString{String: empty.id, Valid: true}
		p.unitBefore = sql.NullString{String: empty.unit, Valid: true}
		_, err := t.ExecContext(ctx, "UPDATE kitchen SET kind = ?, amount = NULL, unit = '', level = ? WHERE id = ?",
			KindLevel, LevelPlenty, empty.id)
		return err
	case held && !numbered && !short:
		// Nothing says how much to add to what is there.
		return nil
	}

	s := stock{id: rand.Text(), name: p.name, place: PlacePantry, kind: KindLevel, level: LevelPlenty}
	if p.list == ListMarket || p.list == ListTopUp {
		s.place = PlaceFridge
	}
	p.kitchenID, p.createdItem = sql.NullString{String: s.id, Valid: true}, true
	if numbered {
		s.kind, s.level, s.unit, s.milli = KindCount, "", q.Unit, q.Milli
		p.kitchenAdded = sql.NullInt64{Int64: q.Milli, Valid: true}
	}
	return insertStock(ctx, t, s)
}

// switchUnit gives an empty item what was bought, in the unit it was bought in.
func switchUnit(ctx context.Context, t *transaction, s *stock, p *purchase, q amount.Quantity) error {
	p.kitchenID = sql.NullString{String: s.id, Valid: true}
	p.kitchenAdded = sql.NullInt64{Int64: q.Milli, Valid: true}
	p.unitBefore = sql.NullString{String: s.unit, Valid: true}
	// What earlier ticks added is gone, and was of another unit.
	if _, err := t.ExecContext(ctx, "UPDATE purchase SET kitchen_added = 0 WHERE kitchen_id = ? AND kitchen_added > 0",
		s.id); err != nil {
		return err
	}
	_, err := t.ExecContext(ctx, "UPDATE kitchen SET amount = ?, unit = ? WHERE id = ?", q.Milli, q.Unit, s.id)
	return err
}

func insertStock(ctx context.Context, t *transaction, s stock) error {
	var counted, level any
	if s.kind == KindCount {
		counted = s.milli
	} else {
		level = s.level
	}
	_, err := t.ExecContext(ctx, `INSERT INTO kitchen (id, name, place, use_soon, kind, amount, unit, level)
		VALUES (?, ?, ?, ?, ?, ?, ?, ?)`, s.id, s.name, s.place, s.useSoon, s.kind, counted, s.unit, level)
	return err
}

// unitBack gives an item its unit of before the purchase, once nothing rests on the new one. It
// tells how the item is kept then, and what it holds.
func unitBack(ctx context.Context, t *transaction, p purchase, kind string, milli int64) (string, int64, error) {
	// A later change of unit starts where this one did.
	res, err := t.ExecContext(ctx, `UPDATE purchase SET unit_before = ? WHERE id = (SELECT min(id) FROM purchase
		WHERE kitchen_id = ? AND id > ? AND unit_before IS NOT NULL)`, p.unitBefore, p.kitchenID, p.id)
	if err != nil {
		return kind, milli, err
	}
	if n, err := res.RowsAffected(); err != nil || n > 0 {
		return kind, milli, err
	}
	// By level, what rests on it are the ticks that found it so; counted, whatever it still holds.
	rests := atHome(milli)
	if kind == KindLevel {
		if err := t.QueryRowContext(ctx, `SELECT EXISTS (SELECT 1 FROM purchase WHERE kitchen_id = ?
			AND level_before IS NOT NULL)`, p.kitchenID).Scan(&rests); err != nil {
			return kind, milli, err
		}
	}
	if !rests {
		_, err = t.ExecContext(ctx, "UPDATE kitchen SET kind = ?, amount = 0, unit = ?, level = NULL WHERE id = ?",
			KindCount, p.unitBefore, p.kitchenID)
		return KindCount, 0, err
	}
	// The unit goes back when the last of them is undone.
	_, err = t.ExecContext(ctx, `UPDATE purchase SET unit_before = ? WHERE id = (SELECT min(id) FROM purchase
		WHERE kitchen_id = ? AND last_needed > (SELECT settled_through FROM household))`, p.unitBefore, p.kitchenID)
	return kind, milli, err
}

// putBack undoes one purchase: its record goes, and with it what it did to the kitchen. What a
// later or another purchase of the same item rests on is handed on to that one.
func putBack(ctx context.Context, t *transaction, id int64) error {
	// Read again: undoing a newer purchase may have handed something to this one.
	all, err := purchases(ctx, t, "id = ?", id)
	if err != nil || len(all) == 0 {
		return err
	}
	p := all[0]
	if _, err := t.ExecContext(ctx, "DELETE FROM purchase WHERE id = ?", id); err != nil {
		return err
	}
	var kind string
	var milli int64
	err = t.QueryRowContext(ctx, "SELECT kind, coalesce(amount, 0) FROM kitchen WHERE id = ? AND removed_at IS NULL",
		p.kitchenID).Scan(&kind, &milli)
	if errors.Is(err, sql.ErrNoRows) {
		return nil
	}
	if err != nil {
		return err
	}

	handedOn := false
	if p.createdItem {
		res, err := t.ExecContext(ctx, `UPDATE purchase SET created_item = 1 WHERE id = (SELECT min(id) FROM purchase
			WHERE kitchen_id = ? AND last_needed > (SELECT settled_through FROM household))`, p.kitchenID)
		if err != nil {
			return err
		}
		n, err := res.RowsAffected()
		if err != nil {
			return err
		}
		handedOn = n > 0
	}

	switch {
	case p.kitchenAdded.Valid && kind == KindCount:
		milli = max(milli-p.kitchenAdded.Int64, 0)
		if _, err := t.ExecContext(ctx, "UPDATE kitchen SET amount = ? WHERE id = ?", milli, p.kitchenID); err != nil {
			return err
		}
	case p.levelBefore.Valid && kind == KindLevel:
		var later sql.NullInt64
		if err := t.QueryRowContext(ctx, `SELECT min(id) FROM purchase WHERE kitchen_id = ? AND id > ?`,
			p.kitchenID, id).Scan(&later); err != nil {
			return err
		}
		if !later.Valid {
			_, err = t.ExecContext(ctx, "UPDATE kitchen SET level = ? WHERE id = ?", p.levelBefore, p.kitchenID)
		} else {
			// The later tick found this one's Plenty, so what was there before this one is now before it.
			_, err = t.ExecContext(ctx, "UPDATE purchase SET level_before = ? WHERE id = ? AND level_before = ?",
				p.levelBefore, later, LevelPlenty)
		}
		if err != nil {
			return err
		}
	}

	if p.unitBefore.Valid {
		if kind, milli, err = unitBack(ctx, t, p, kind, milli); err != nil {
			return err
		}
	}

	if !p.createdItem || handedOn {
		return nil
	}
	empty := kind == KindCount && !atHome(milli)
	if kind == KindLevel {
		// One the purchase made by level is nothing without it, unless a later tick bought it too.
		var others bool
		if err := t.QueryRowContext(ctx, "SELECT EXISTS (SELECT 1 FROM purchase WHERE kitchen_id = ?)",
			p.kitchenID).Scan(&others); err != nil {
			return err
		}
		empty = !others
	}
	if empty {
		_, err = t.ExecContext(ctx, "DELETE FROM kitchen WHERE id = ?", p.kitchenID)
	}
	return err
}
