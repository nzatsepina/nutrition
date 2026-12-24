package planner

import (
	"cmp"
	"context"
	"crypto/rand"
	"maps"
	"math/big"
	"slices"
	"strconv"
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
	ticked                      string // what ticks bought for each row, as tickedRows reads it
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
	if !ok || q.Unit != amount.Unit(unit) || q.Milli%1000 != 0 {
		return 1000, false
	}
	return q.Milli, true
}

// sameUnit reports whether a number means the same in either unit.
func sameUnit(a, b string) bool {
	one, ok1 := perUnit(a)
	other, ok2 := perUnit(b)
	return ok1 && ok2 && one == other && amount.Comparable(inUnit(0, a), inUnit(0, b))
}

// toBase holds a counted item in g or ml where it was given in cups or spoons of a known food, so
// that it is counted for the row its needs are on.
func (s *stock) toBase() {
	held := inUnit(s.milli, s.unit)
	q, _ := inBase(s.name, held, new(big.Rat).SetInt64(s.milli))
	if q.Unit == held.Unit {
		return
	}
	bought, _ := inBase(s.name, inUnit(s.bought, s.unit), new(big.Rat).SetInt64(s.bought))
	s.unit, s.milli, s.bought = q.Unit, q.Milli, min(bought.Milli, q.Milli)
}

// ticks is what the ticks of one row did to an item kept by level.
type ticks struct {
	left  int64 // of what they bought, in thousandths: 0 for a row without a number
	whole int64 // how many of them bought all the row asked, which makes the item plenty
}

func (s stock) tickedRows() map[string]ticks {
	rows := map[string]ticks{}
	for line := range strings.Lines(s.ticked) {
		var of ticks
		key, numbers, _ := strings.Cut(strings.TrimSuffix(line, "\n"), "\t")
		left, whole, _ := strings.Cut(numbers, "\t")
		of.left, _ = strconv.ParseInt(left, 10, 64)
		of.whole, _ = strconv.ParseInt(whole, 10, 64)
		rows[key] = of
	}
	return rows
}

func (s *stock) setTickedRows(rows map[string]ticks) {
	var lines []string
	for _, key := range slices.Sorted(maps.Keys(rows)) {
		if of := rows[key]; of != (ticks{}) {
			lines = append(lines, key+"\t"+strconv.FormatInt(of.left, 10)+"\t"+strconv.FormatInt(of.whole, 10))
		}
	}
	s.ticked = strings.Join(lines, "\n")
}

func (s stock) countedFor() string {
	if s.kind == KindLevel {
		return ""
	}
	return rowKey(s.name, inUnit(s.milli, s.unit), true)
}

func (s stock) shownLevel() string {
	for _, of := range s.tickedRows() {
		if of.whole > 0 {
			return LevelPlenty
		}
	}
	return s.level
}

// covers reports whether a person's word is that there is enough.
func (s stock) covers() bool { return s.level == LevelSome || s.level == LevelPlenty }

// clearTicked forgets what ticks bought for a row, once a person has said how much of it there is,
// and reports whether there was any. An item of another name or a removed one may come back.
func clearTicked(ctx context.Context, t *transaction, row string) (bool, error) {
	byLevel, err := readStock(ctx, t, "kind = ?", KindLevel)
	if err != nil {
		return false, err
	}
	cleared := false
	for _, s := range byLevel {
		rows := s.tickedRows()
		if _, ok := rows[row]; !ok {
			continue
		}
		delete(rows, row)
		s.setTickedRows(rows)
		if err := saveStock(ctx, t, s); err != nil {
			return false, err
		}
		cleared = true
	}
	return cleared, nil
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
		s.row = s.countedFor()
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
// lacks it. Items counted in the row's own unit are taken off, and what is left of what its ticks
// bought into items kept by level. Where nothing is counted in it, a person's word covers all of it.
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
			of, ok := k.tickedRows()[r.key]
			short -= of.left
			covered = covered || ok && !r.numbered || k.covers()
		default:
			covered = covered || something(s.spare[k.row])
		}
	}
	if r.numbered && !something(short) || !counted && covered {
		return 0
	}
	return short
}

// stockUp puts what a tick bought into the kitchen, and notes on the purchase what that changed.
// whole says that it was all the row asked.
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
		case k.kind == KindLevel && (!r.numbered || !k.byTick):
			into = cmp.Or(into, k)
		}
	}
	if into == nil {
		p.madeItem = true
		into = &stock{id: rand.Text(), name: r.name, place: placeOf(r.name, r.quantity.Unit), kind: KindLevel,
			level: LevelNone, byTick: true}
		switch {
		case into.place != "":
		case p.list == ListMarket || p.list == ListTopUp:
			into.place = PlaceFridge
		default:
			into.place = PlacePantry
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
	} else {
		rows := into.tickedRows()
		of := rows[r.key]
		of.left = min(of.left+p.amount, mostHeld)
		if p.whole = whole; whole {
			of.whole++
		}
		rows[r.key] = of
		into.setTickedRows(rows)
	}
	return saveStock(ctx, t, *into)
}

// putBack undoes one purchase from its own record, and reports whether the kitchen no longer had
// anything to take back from.
func putBack(ctx context.Context, t *transaction, p purchase) (kept bool, err error) {
	if _, err := t.ExecContext(ctx, "DELETE FROM purchase WHERE id = ?", p.id); err != nil {
		return false, err
	}
	if _, err := t.ExecContext(ctx, "UPDATE added_item SET to_buy = min(to_buy + ?, ?) WHERE row_key = ?",
		p.toAdded, mostHeld, p.row); err != nil {
		return false, err
	}
	// Taken from a removed item too: brought back, it must not hold what was never bought.
	items, err := readStock(ctx, t, "id = ?", p.item)
	if err != nil || len(items) == 0 {
		return true, err
	}
	s := items[0]
	rows := s.tickedRows()
	of, ticked := rows[p.row]
	switch {
	case p.kitchenAdded.Valid && s.kind == KindCount && amount.Comparable(inUnit(0, p.unit.String), inUnit(0, s.unit)):
		s.milli = max(s.milli-p.kitchenAdded.Int64, 0)
		s.bought = max(s.bought-p.kitchenAdded.Int64, 0)
	case !p.kitchenAdded.Valid && ticked:
		of.left = max(of.left-p.amount, 0)
		if p.whole {
			of.whole = max(of.whole-1, 0)
		}
		rows[p.row] = of
		s.setTickedRows(rows)
	case !p.kitchenAdded.Valid && s.kind == KindLevel && !p.whole:
		// Passed days may have eaten all of it.
		return s.covers(), nil
	default:
		return true, nil
	}
	if p.madeItem && s.byTick && !s.removed && !something(s.milli) && s.ticked == "" {
		_, err := t.ExecContext(ctx, "DELETE FROM kitchen WHERE id = ?", s.id)
		return false, err
	}
	return false, saveStock(ctx, t, s)
}
