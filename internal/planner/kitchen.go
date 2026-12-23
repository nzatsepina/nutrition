package planner

import (
	"cmp"
	"context"
	"crypto/rand"
	"database/sql"
	"encoding/json"
	"errors"
	"maps"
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
	all, err := readShopping(ctx, t)
	if err != nil {
		return nil, err
	}
	held := map[string]int64{} // by the row it is counted for
	for _, s := range all.kitchen {
		if s.kind == KindCount {
			held[s.row] += s.milli
		}
	}
	// By name, a need that no item is counted in the unit of: the first one that is short, if any.
	others := map[string]*shopRow{}
	short := map[string]bool{} // the names of which any need is short
	for _, key := range slices.Sorted(maps.Keys(all.rows)) {
		r := all.rows[key]
		name, lacks := amount.Key(r.name), all.short(r) > 0
		if _, counted := held[key]; len(r.needs) > 0 && !counted &&
			(others[name] == nil || lacks && all.short(others[name]) == 0) {
			others[name] = r
		}
		short[name] = short[name] || lacks
	}

	items := []KitchenItem{}
	for _, s := range all.kitchen {
		item := KitchenItem{ID: s.id, Name: s.name, Place: s.place, UseSoon: s.useSoon, Kind: s.kind, Unit: s.unit,
			Standing: StandingNotInPlan}
		if s.kind == KindLevel {
			level := s.shownLevel()
			item.Level = &level
		}
		r, own := all.rows[s.row], true
		if r == nil || len(r.needs) == 0 {
			r, own = others[s.key], false
		}
		if r != nil {
			need := strings.Join(r.texts, ", ")
			if r.numbered {
				need = r.quantity.String()
			}
			item.Standing = standing(all.short(r) == 0, own && something(held[s.row]))
			if s.kind == KindLevel {
				need = LevelSome
				gap := slices.Index(levels, LevelSome) - slices.Index(levels, *item.Level)
				item.Standing = standing(!short[s.key], gap <= 1)
			}
			item.Need = &need
		}
		if s.kind == KindCount {
			per, _ := perUnit(s.unit)
			holds := float64(s.milli) / float64(per)
			item.Amount = &holds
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
		s.kind, s.level, s.ticked, s.unit, s.milli, s.bought = *a.Kind, "", "", "", 0, 0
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
			s.level, s.ticked = *a.Level, ""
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
			if !amount.Comparable(inUnit(0, s.unit), inUnit(0, unit)) {
				was, _ := perUnit(s.unit)
				s.milli, s.bought = min(s.milli*per/was, mostHeld), 0
			}
			s.unit = unit
		}
		if a.Amount != nil {
			milli, err := thousandthsOf(*a.Amount, s.unit)
			if err != nil {
				return err
			}
			s.milli, s.bought = milli, 0
		}
		s.toBase()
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
	return kitchenChange(ctx, t, s.id, func() (bool, error) {
		if s.kind == KindCount {
			if _, err := clearTicked(ctx, t, s.countedFor()); err != nil {
				return false, err
			}
		}
		return true, saveStock(ctx, t, s)
	})
}

// findStock gives an item that has not been removed.
func findStock(ctx context.Context, t *transaction, id string) (stock, error) {
	found, err := readStock(ctx, t, "id = ? AND "+inKitchen, id)
	if err == nil && len(found) == 0 {
		err = refuse(NotFound)
	}
	if err != nil {
		return stock{}, err
	}
	return found[0], nil
}

func kitchenUpdate(ctx context.Context, t *transaction, args json.RawMessage) (change, error) {
	a, err := decode[struct {
		itemArgs
		// What the change replaces, as it was shown.
		Was      *json.Number `json:"was"`
		WasUnit  *string      `json:"wasUnit"`
		WasLevel *string      `json:"wasLevel"`
	}](args)
	if err != nil {
		return change{}, err
	}
	was, err := findStock(ctx, t, a.ID)
	if err != nil {
		return change{}, err
	}
	if a.WasLevel != nil && (was.kind != KindLevel || *a.WasLevel != was.shownLevel()) {
		return change{}, refuse(Changed)
	}
	if a.Amount != nil || a.Was != nil || a.WasUnit != nil {
		if err := replaces(was, a.Was, a.WasUnit, a.Kind != nil); err != nil {
			return change{}, err
		}
		// Shown in cups and held in grams: a new number alone was typed in cups too.
		if a.Amount != nil && a.Unit == nil && a.WasUnit != nil && *a.WasUnit != was.unit {
			a.Unit = a.WasUnit
		}
	}
	now := was
	if err := a.apply(&now); err != nil {
		return change{}, err
	}
	now.byTick = false
	return kitchenChange(ctx, t, a.ID, func() (bool, error) {
		cleared := false
		// Counted food brought to another row, by a new name or kind, is as good as typed there.
		if row := now.countedFor(); now.kind == KindCount && (a.Amount != nil || a.Unit != nil || row != was.row) {
			if cleared, err = clearTicked(ctx, t, row); err != nil {
				return false, err
			}
		}
		return cleared || now != was, saveStock(ctx, t, now)
	})
}

// replaces refuses a change to how much there is that would undo what somebody else did
// meanwhile. A new kind starts the item afresh, so an amount that comes with it need not say what
// it replaces.
func replaces(s stock, was *json.Number, unit *string, newKind bool) error {
	switch {
	case s.kind == KindLevel && was == nil && unit == nil:
		return nil
	case s.kind == KindLevel:
		return refuse(Changed)
	case unit == nil && newKind:
		return refuse(Changed)
	case unit == nil:
		return refuse(Invalid)
	}
	shown := stock{name: s.name, kind: KindCount, unit: *unit, milli: s.milli}
	if shown.toBase(); shown.unit != s.unit {
		return refuse(Changed)
	}
	if was == nil {
		return nil
	}
	held, err := thousandthsOf(*was, *unit)
	if err != nil {
		return err
	}
	shown.unit, shown.milli = *unit, held
	if shown.toBase(); shown.milli != s.milli {
		return refuse(Changed)
	}
	return nil
}

// inOwnUnit reads a number shown in a unit into thousandths of the base unit the item is counted in.
func (s stock) inOwnUnit(n json.Number, unit string) (int64, error) {
	shown := stock{name: s.name, kind: KindCount, unit: unit}
	if shown.toBase(); !amount.Comparable(inUnit(0, shown.unit), inUnit(0, s.unit)) {
		return 0, refuse(Changed)
	}
	milli, err := thousandthsOf(n, unit)
	shown.unit, shown.milli = unit, milli
	shown.toBase()
	return shown.milli, err
}

func kitchenStep(ctx context.Context, t *transaction, args json.RawMessage) (change, error) {
	a, err := decode[struct {
		ID   string      `json:"id"`
		Was  json.Number `json:"was"`
		Now  json.Number `json:"now"`
		Unit *string     `json:"unit"` // as shown; left out, the item's own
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
	unit := s.unit
	if a.Unit != nil {
		unit = strings.TrimRight(tidy(*a.Unit), " .,;:")
	}
	was, err := s.inOwnUnit(a.Was, unit)
	if err != nil {
		return change{}, err
	}
	now, err := s.inOwnUnit(a.Now, unit)
	if err != nil {
		return change{}, err
	}
	next := min(max(s.milli+now-was, 0), mostHeld)
	changed := next != s.milli
	s.milli, s.bought, s.byTick = next, min(s.bought, next), false
	return kitchenChange(ctx, t, a.ID, func() (bool, error) { return changed, saveStock(ctx, t, s) })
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
