package planner

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"slices"
	"time"
)

// slots are a day's meals, in the order they are eaten and sent.
var slots = []string{SlotBreakfast, SlotMain, SlotOther}

var mealCommands = map[string]command{"meal.put": putMeal}

// Placed is a slot of a date and the dish on it, nil while it is empty.
type Placed struct {
	Date string `json:"date"`
	Slot string `json:"slot"`
	Dish *Dish  `json:"dish"`
}

// plannable reports whether meals of this date may be changed: it is one of the days sent.
func (t *transaction) plannable(date string) bool {
	_, err := time.Parse(dateLayout, date)
	return err == nil && date >= addDays(t.today, -daysShown) && date <= addDays(t.today, daysShown)
}

// putMeal puts a dish on a slot or empties it, so long as the slot holds what the sender saw.
// A removed dish is taken too: undoing its replacement puts it back.
// With undo, the put takes an earlier one back, and says nothing about what any dish suits.
func putMeal(ctx context.Context, t *transaction, args json.RawMessage) (change, error) {
	a, err := decode[struct {
		Date string  `json:"date"`
		Slot string  `json:"slot"`
		Dish *string `json:"dish"`
		Was  *string `json:"was"`
		Undo *struct {
			Of    string   `json:"of"`    // the id of the put taken back
			Suits []string `json:"suits"` // what its dish suited before, if that put added the slot
		} `json:"undo"`
	}](args)
	if err != nil {
		return change{}, err
	}
	if !t.plannable(a.Date) || !slices.Contains(slots, a.Slot) {
		return change{}, refuse(Invalid)
	}
	var held, dish, was string // empty for no dish
	err = t.QueryRowContext(ctx, "SELECT dish_id FROM meal WHERE date = ? AND slot = ?", a.Date, a.Slot).Scan(&held)
	if err != nil && !errors.Is(err, sql.ErrNoRows) {
		return change{}, err
	}
	if a.Dish != nil {
		dish = *a.Dish
	}
	if a.Was != nil {
		was = *a.Was
	}
	if held != was {
		return change{}, refuse(Changed)
	}

	before, after := Placed{Date: a.Date, Slot: a.Slot}, Placed{Date: a.Date, Slot: a.Slot}
	if held != "" {
		if before.Dish, err = readDish(ctx, t, held); err != nil {
			return change{}, err
		}
	}
	changed := held != dish
	if a.Undo != nil {
		// A put that never took effect left nothing to take back: what is on the meal is somebody else's.
		var done bool
		err = t.QueryRowContext(ctx, "SELECT EXISTS (SELECT 1 FROM command WHERE id = ?)", a.Undo.Of).Scan(&done)
		if err != nil {
			return change{}, err
		}
		if !done {
			return change{}, refuse(Changed)
		}
		if a.Undo.Suits != nil && held != "" {
			untaught, err := unteach(ctx, t, held, a.Slot, a.Undo.Suits)
			if err != nil {
				return change{}, err
			}
			changed = changed || untaught
		}
	}
	if dish == "" {
		_, err = t.ExecContext(ctx, "DELETE FROM meal WHERE date = ? AND slot = ?", a.Date, a.Slot)
		return change{before: before, after: after, changed: changed}, err
	}
	d, err := readDish(ctx, t, dish)
	if err != nil {
		return change{}, err
	}
	// Placing a dish by hand says it suits that meal.
	if a.Undo == nil && !slices.Contains(d.Suits, a.Slot) {
		d.Suits = inSlotOrder(append(d.Suits, a.Slot))
		if err := writeDish(ctx, t, d); err != nil {
			return change{}, err
		}
		changed = true
	}
	if err := writeMeal(ctx, t, a.Date, a.Slot, dish); err != nil {
		return change{}, err
	}
	// Read again: the date it is now on bears on whether it is new.
	after.Dish, err = readDish(ctx, t, dish)
	return change{before: before, after: after, changed: changed}, err
}

// unteach gives a dish back the meals it suited before a put added slot, unless they have been
// changed since, and says whether it did.
func unteach(ctx context.Context, t *transaction, dish, slot string, before []string) (bool, error) {
	d, err := readDish(ctx, t, dish)
	if err != nil {
		return false, err
	}
	taught := inSlotOrder(append(slices.Clone(before), slot))
	before = inSlotOrder(before)
	if !slices.Equal(d.Suits, taught) || slices.Equal(taught, before) {
		return false, nil
	}
	d.Suits = before
	return true, writeDish(ctx, t, d)
}

func writeMeal(ctx context.Context, t *transaction, date, slot, dish string) error {
	_, err := t.ExecContext(ctx, `INSERT INTO meal (date, slot, dish_id) VALUES (?, ?, ?)
		ON CONFLICT (date, slot) DO UPDATE SET dish_id = excluded.dish_id`, date, slot, dish)
	return err
}

func mealSnapshot(ctx context.Context, t *transaction, s *Snapshot) error {
	rows, err := t.QueryContext(ctx, "SELECT date, slot, dish_id FROM meal WHERE date BETWEEN ? AND ?",
		s.DaysFrom, s.DaysTo)
	if err != nil {
		return err
	}
	defer func() { _ = rows.Close() }()
	planned := map[string]map[string]string{}
	for rows.Next() {
		var date, slot, dish string
		if err := rows.Scan(&date, &slot, &dish); err != nil {
			return err
		}
		if planned[date] == nil {
			planned[date] = map[string]string{}
		}
		planned[date][slot] = dish
	}
	s.Days = []Day{}
	for date := s.DaysFrom; date <= s.DaysTo; date = addDays(date, 1) {
		day := Day{Date: date, Meals: []Meal{}}
		for _, slot := range slots {
			if dish, ok := planned[date][slot]; ok {
				day.Meals = append(day.Meals, Meal{Slot: slot, Dish: dish})
			}
		}
		s.Days = append(s.Days, day)
	}
	return rows.Err()
}
