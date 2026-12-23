package planner

import (
	"cmp"
	"context"
	"crypto/rand"
	"database/sql"
	"encoding/json"
	"errors"
	"math/big"
	"slices"
	"strings"
	"unicode/utf8"

	"github.com/nzatsepina/nutrition/internal/amount"
)

var kitchenCommands = map[string]command{
	"kitchen.create":  kitchenCreate,
	"kitchen.update":  kitchenUpdate,
	"kitchen.step":    kitchenStep,
	"kitchen.remove":  kitchenRemove,
	"kitchen.restore": kitchenRestore,
}

// kitchenItems gives the kitchen in name order, each item with what the plan uses of it, compared
// as the shopping list compares.
func kitchenItems(ctx context.Context, t *transaction) ([]KitchenItem, error) {
	all, err := readStock(ctx, t)
	if err != nil {
		return nil, err
	}
	rows, err := shopRows(ctx, t)
	if err != nil {
		return nil, err
	}
	reserve(all, rows)
	keys := make([]string, 0, len(rows))
	for key, r := range rows {
		if len(r.needs) > 0 {
			keys = append(keys, key)
		}
	}
	slices.Sort(keys)
	// compares reports whether any item of the row's name is counted in its unit.
	compares := func(r *shopRow) bool {
		return r.numbered && slices.ContainsFunc(all, func(s stock) bool {
			return s.key == amount.Key(r.name) && s.kind == KindCount && amount.Comparable(r.quantity, s.quantity())
		})
	}
	shown := func(r *shopRow) string {
		if r.numbered {
			return r.quantity.String()
		}
		return strings.Join(r.texts, ", ")
	}

	items := []KitchenItem{}
	for _, s := range all {
		var mine, other *shopRow
		var total int64
		for _, key := range keys {
			r := rows[key]
			if amount.Key(r.name) != s.key {
				continue
			}
			if s.kind == KindCount && r.numbered && amount.Comparable(r.quantity, s.quantity()) {
				mine = r
			} else if other == nil && !compares(r) {
				other = r
			}
		}
		if mine != nil {
			for _, o := range all {
				if o.key == s.key && o.kind == KindCount && amount.Comparable(mine.quantity, o.quantity()) {
					total += o.milli
				}
			}
		}

		item := KitchenItem{ID: s.id, Name: s.name, Place: s.place, UseSoon: s.useSoon, Kind: s.kind, Unit: s.unit,
			Standing: StandingNotInPlan}
		need := ""
		switch {
		case s.kind == KindLevel:
			level := s.level
			item.Level = &level
			if mine != nil || other != nil {
				need = LevelSome
				gap := slices.Index(levels, LevelSome) - slices.Index(levels, s.level)
				item.Standing = standing(gap <= 0, gap == 1)
			}
		case mine != nil:
			need = shown(mine)
			_, covered := lacking(all, mine.name, mine.quantity, true)
			item.Standing = standing(covered, atHome(total))
		case other != nil:
			need = shown(other)
			_, covered := lacking(all, other.name, other.quantity, other.numbered)
			item.Standing = standing(covered, false)
		}
		if s.kind == KindCount {
			per, _ := perUnit(s.unit)
			held := float64(s.milli) / float64(per)
			item.Amount = &held
		}
		if item.Standing != StandingNotInPlan {
			item.Need = &need
		}
		items = append(items, item)
	}
	slices.SortFunc(items, func(a, b KitchenItem) int {
		return cmp.Or(cmp.Compare(amount.Key(a.Name), amount.Key(b.Name)), cmp.Compare(a.ID, b.ID))
	})
	return items, nil
}

func standing(enough, short bool) string {
	switch {
	case enough:
		return StandingEnough
	case short:
		return StandingMightRunShort
	}
	return StandingBuyMore
}

func kitchenSnapshot(ctx context.Context, t *transaction, s *Snapshot) error {
	var err error
	s.Kitchen, err = kitchenItems(ctx, t)
	return err
}

// shownItem is an item as a command's result tells it: nil when the kitchen does not have it.
func shownItem(ctx context.Context, t *transaction, id string) (any, error) {
	items, err := kitchenItems(ctx, t)
	if err != nil {
		return nil, err
	}
	for _, item := range items {
		if item.ID == id {
			return item, nil
		}
	}
	return nil, nil
}

// kitchenChange tells the item before and after work.
func kitchenChange(ctx context.Context, t *transaction, id string, work func() (bool, error)) (change, error) {
	before, err := shownItem(ctx, t, id)
	if err != nil {
		return change{}, err
	}
	changed, err := work()
	if err != nil {
		return change{}, err
	}
	after, err := shownItem(ctx, t, id)
	return change{before: before, after: after, changed: changed}, err
}

// itemArgs is what may be said about an item. What is left out stays as it is.
type itemArgs struct {
	ID      string       `json:"id"`
	Name    *string      `json:"name"`
	Place   *string      `json:"place"`
	UseSoon *bool        `json:"useSoon"`
	Kind    *string      `json:"kind"`
	Amount  *json.Number `json:"amount"` // in the unit
	Unit    *string      `json:"unit"`
	Level   *string      `json:"level"`
}

// thousandthsOf reads a number of the unit into thousandths of its base unit, to the nearest one:
// a page's arithmetic leaves tails such as 1.2000000000000002.
func thousandthsOf(n json.Number, unit string) (int64, error) {
	q, ok := amount.Read(n.String())
	per, known := perUnit(unit)
	if !ok || !known || q.Family != amount.Pieces || q.Unit != "" || q.Milli > mostHeld/(per/1000) {
		return 0, refuse(Invalid)
	}
	exact, _ := amount.Exact(n.String())
	return nearest(exact.Mul(exact, big.NewRat(per, 1000)), 1), nil
}

// mostHeld is the largest amount the amount package takes.
const mostHeld = 1_000_000_000_000

// apply puts what was said on the item.
func (a itemArgs) apply(s *stock) error {
	if a.Name != nil {
		s.name = tidy(*a.Name)
	}
	if a.Place != nil {
		s.place = *a.Place
	}
	if a.UseSoon != nil {
		s.useSoon = *a.UseSoon
	}
	if a.Kind != nil && *a.Kind != s.kind {
		s.kind, s.level, s.unit, s.milli = *a.Kind, "", "", 0
		if s.kind == KindLevel {
			s.level = LevelSome
		}
	} else if a.Kind == nil && (s.kind == KindLevel && (a.Amount != nil || a.Unit != nil) ||
		s.kind == KindCount && a.Level != nil) {
		return refuse(Changed)
	}
	if s.name == "" || utf8.RuneCountInString(s.name) > longestItemName ||
		!slices.Contains([]string{PlaceFridge, PlaceFreezer, PlacePantry}, s.place) {
		return refuse(Invalid)
	}
	switch s.kind {
	case KindLevel:
		if a.Level != nil {
			s.level = *a.Level
		}
		if !slices.Contains(levels, s.level) {
			return refuse(Invalid)
		}
	case KindCount:
		if a.Unit != nil {
			unit := strings.TrimRight(tidy(*a.Unit), " .,;:")
			per, ok := perUnit(unit)
			if !ok || utf8.RuneCountInString(unit) > longestItemAmount {
				return refuse(Invalid)
			}
			// Another kind of unit keeps the number; the same kind keeps the quantity.
			if !amount.Comparable(s.quantity(), (stock{unit: unit}).quantity()) {
				was, _ := perUnit(s.unit)
				s.milli = min(s.milli*per/was, mostHeld)
			}
			s.unit = unit
		}
		if a.Amount != nil {
			milli, err := thousandthsOf(*a.Amount, s.unit)
			if err != nil {
				return err
			}
			s.milli = milli
		}
	default:
		return refuse(Invalid)
	}
	return nil
}

func kitchenCreate(ctx context.Context, t *transaction, args json.RawMessage) (change, error) {
	a, err := decode[itemArgs](args)
	if err != nil {
		return change{}, err
	}
	// The page names the item itself, so that what it does next can say which one it means.
	if a.ID == "" {
		a.ID = rand.Text()
	}
	if a.Kind == nil || len(a.ID) > longestID {
		return change{}, refuse(Invalid)
	}
	s := stock{id: a.ID, kind: *a.Kind}
	if s.kind == KindLevel {
		s.level = LevelSome
	}
	if err := a.apply(&s); err != nil {
		return change{}, err
	}
	var taken bool
	if err := t.QueryRowContext(ctx, "SELECT EXISTS (SELECT 1 FROM kitchen WHERE id = ?)", s.id).Scan(&taken); err != nil {
		return change{}, err
	}
	if taken {
		return change{}, refuse(Exists)
	}
	return kitchenChange(ctx, t, s.id, func() (bool, error) { return true, insertStock(ctx, t, s) })
}

// findStock gives an item that has not been removed.
func findStock(ctx context.Context, t *transaction, id string) (stock, error) {
	all, err := readStock(ctx, t)
	if err != nil {
		return stock{}, err
	}
	i := slices.IndexFunc(all, func(s stock) bool { return s.id == id })
	if i < 0 {
		return stock{}, refuse(NotFound)
	}
	return all[i], nil
}

func kitchenUpdate(ctx context.Context, t *transaction, args json.RawMessage) (change, error) {
	a, err := decode[struct {
		itemArgs
		Was *json.Number `json:"was"` // the amount a typed one replaces
	}](args)
	if err != nil {
		return change{}, err
	}
	was, err := findStock(ctx, t, a.ID)
	if err != nil {
		return change{}, err
	}
	// A typed amount would undo what somebody else did meanwhile.
	if a.Was != nil && a.Amount != nil {
		held, err := thousandthsOf(*a.Was, was.unit)
		if err != nil {
			return change{}, err
		}
		if was.kind != KindCount || held != was.milli {
			return change{}, refuse(Changed)
		}
	}
	now := was
	if err := a.apply(&now); err != nil {
		return change{}, err
	}
	return kitchenChange(ctx, t, a.ID, func() (bool, error) {
		if now == was {
			return false, nil
		}
		// The ticks' records are amounts of the old kind of unit, so they no longer touch the item.
		if now.kind != was.kind || now.kind == KindCount && !amount.Comparable(was.quantity(), now.quantity()) {
			if _, err := t.ExecContext(ctx, `UPDATE purchase SET kitchen_id = NULL, kitchen_added = NULL,
				level_before = NULL, unit_before = NULL, created_item = 0 WHERE kitchen_id = ?`, a.ID); err != nil {
				return false, err
			}
		}
		var counted, level any
		if now.kind == KindCount {
			counted = now.milli
		} else {
			level = now.level
		}
		_, err := t.ExecContext(ctx, `UPDATE kitchen SET name = ?, place = ?, use_soon = ?, kind = ?, amount = ?,
			unit = ?, level = ? WHERE id = ?`, now.name, now.place, now.useSoon, now.kind, counted, now.unit, level, a.ID)
		return true, err
	})
}

func kitchenStep(ctx context.Context, t *transaction, args json.RawMessage) (change, error) {
	a, err := decode[struct {
		ID  string      `json:"id"`
		Was json.Number `json:"was"`
		Now json.Number `json:"now"`
	}](args)
	if err != nil {
		return change{}, err
	}
	s, err := findStock(ctx, t, a.ID)
	if err != nil {
		return change{}, err
	}
	if s.kind != KindCount {
		return change{}, refuse(Changed)
	}
	was, err := thousandthsOf(a.Was, s.unit)
	if err != nil {
		return change{}, err
	}
	now, err := thousandthsOf(a.Now, s.unit)
	if err != nil {
		return change{}, err
	}
	next := min(max(s.milli+now-was, 0), mostHeld)
	return kitchenChange(ctx, t, a.ID, func() (bool, error) {
		_, err := t.ExecContext(ctx, "UPDATE kitchen SET amount = ? WHERE id = ?", next, a.ID)
		return next != s.milli, err
	})
}

func kitchenRemove(ctx context.Context, t *transaction, args json.RawMessage) (change, error) {
	return setRemoved(ctx, t, args, sql.NullString{String: t.now.UTC().Format(timeLayout), Valid: true})
}

func kitchenRestore(ctx context.Context, t *transaction, args json.RawMessage) (change, error) {
	return setRemoved(ctx, t, args, sql.NullString{})
}

// setRemoved removes an item or brings it back. Doing either twice is harmless.
func setRemoved(ctx context.Context, t *transaction, args json.RawMessage, at sql.NullString) (change, error) {
	a, err := decode[struct {
		ID string `json:"id"`
	}](args)
	if err != nil {
		return change{}, err
	}
	var removed bool
	err = t.QueryRowContext(ctx, "SELECT removed_at IS NOT NULL FROM kitchen WHERE id = ?", a.ID).Scan(&removed)
	if errors.Is(err, sql.ErrNoRows) {
		return change{}, refuse(NotFound)
	}
	if err != nil {
		return change{}, err
	}
	return kitchenChange(ctx, t, a.ID, func() (bool, error) {
		if removed == at.Valid {
			return false, nil
		}
		_, err := t.ExecContext(ctx, "UPDATE kitchen SET removed_at = ? WHERE id = ?", at, a.ID)
		return true, err
	})
}
