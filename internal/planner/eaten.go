package planner

import (
	"cmp"
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"reflect"
	"slices"
	"time"
	"unicode/utf8"
)

var (
	portions = []float64{0.5, 0.75, 1, 1.5, 2}
	// roughKcal are the sizes food typed in may have: small, medium, large.
	roughKcal = []float64{300, 600, 900}
)

// claude.eaten.put is not one the page may send: it takes the figures as they are now, where the
// page sends those the person saw when they tapped.
var eatenCommands = map[string]command{
	"eaten.put":        putEaten,
	"claude.eaten.put": claudePutEaten,
	"eaten.remove":     removeEaten,
}

// putEaten keeps a record of what the acting person ate, so long as it holds what the sender saw.
// Before and After are their *Eaten, Before nil where there was none.
func putEaten(ctx context.Context, t *transaction, args json.RawMessage) (change, error) {
	a, err := decode[struct {
		Eaten
		Was *string `json:"was"`
	}](args)
	if err != nil {
		return change{}, err
	}
	stored, err := readRecord(ctx, t, a.ID)
	if err != nil {
		return change{}, err
	}
	return keepEaten(ctx, t, stored, &a.Eaten, a.Was, false)
}

// claudePutEaten is eaten.put for a caller with no page: it names a dish, or types a name and a
// rough size, and the food and what was planned are read here. A record keeps what it held.
func claudePutEaten(ctx context.Context, t *transaction, args json.RawMessage) (change, error) {
	a, err := decode[struct {
		ID      string   `json:"id"`
		Date    string   `json:"date"`
		Slot    *string  `json:"slot"`
		Mark    string   `json:"mark"`
		State   string   `json:"state"`
		Dish    *string  `json:"dish"`
		Name    string   `json:"name"`
		Kcal    *float64 `json:"kcal"`
		Portion float64  `json:"portion"` // 1 when left out
		Was     *string  `json:"was"`
	}](args)
	if err != nil {
		return change{}, err
	}
	stored, err := readRecord(ctx, t, a.ID)
	if err != nil {
		return change{}, err
	}
	e := &Eaten{ID: a.ID, Date: a.Date, Slot: a.Slot, Mark: a.Mark, State: a.State, Dish: a.Dish,
		Name: a.Name, Portion: cmp.Or(a.Portion, 1)}
	switch {
	case stored != nil:
		e.Planned = stored.Planned
	case a.Slot != nil:
		if e.Planned, err = plannedNow(ctx, t, a.Date, *a.Slot); err != nil {
			return change{}, err
		}
	}
	switch {
	case a.State != StateEaten:
		if a.Dish != nil || a.Name != "" || a.Kcal != nil {
			return change{}, refuse(Invalid)
		}
		if p := e.Planned; p != nil {
			e.Dish, e.Name = &p.Dish, p.Name
		}
	case a.Dish == nil:
		e.Food = &Food{Kcal: a.Kcal}
	case a.Name != "" || a.Kcal != nil:
		return change{}, refuse(Invalid)
	case stored != nil && stored.Food != nil && stored.Dish != nil && *stored.Dish == *a.Dish:
		e.Name, e.Food = stored.Name, stored.Food
	default:
		d, err := readDish(ctx, t, *a.Dish)
		if err != nil {
			return change{}, err
		}
		// Once the planned dish is removed, what the record kept of it is what was eaten, as on the page.
		if p := e.Planned; d.Removed && stored != nil && p != nil && p.Dish == d.ID {
			e.Name, e.Food = p.Name, &Food{Kcal: p.Kcal}
			break
		}
		e.Name = d.Name
		e.Food = &Food{Kcal: d.Kcal, Protein: d.Protein, Fibre: d.Fibre, Fat: d.Fat, Carb: d.Carb, Vitamins: d.Vitamins}
		// Eaten as planned is measured against the figures just taken, so that it is no difference.
		if p := e.Planned; p != nil && p.Dish == d.ID {
			e.Planned = &Planned{Dish: p.Dish, Name: p.Name, Kcal: d.Kcal}
		}
	}
	return keepEaten(ctx, t, stored, e, a.Was, true)
}

// plannedNow gives what the plan has on a slot, nil while it is empty.
func plannedNow(ctx context.Context, t *transaction, date, slot string) (*Planned, error) {
	var id string
	err := t.QueryRowContext(ctx, "SELECT dish_id FROM meal WHERE date = ? AND slot = ?", date, slot).Scan(&id)
	if errors.Is(err, sql.ErrNoRows) {
		return nil, nil
	}
	if err != nil {
		return nil, err
	}
	d, err := readDish(ctx, t, id)
	if err != nil {
		return nil, err
	}
	return &Planned{Dish: d.ID, Name: d.Name, Kcal: d.Kcal}, nil
}

// keepEaten writes e over stored, which is the acting person's record of e's id, or nil. keepMark
// leaves a record that holds e's content already under its own mark, which a waiting screen names.
func keepEaten(ctx context.Context, t *transaction, stored, e *Eaten, was *string, keepMark bool) (change, error) {
	if err := checkEaten(ctx, t, e); err != nil {
		return change{}, err
	}
	// The day of a record stays: moving it would reach one too old to be changed.
	if stored != nil && stored.Date != e.Date {
		return change{}, refuse(Invalid)
	}
	same := false
	if stored != nil {
		marked := *stored
		marked.Mark = e.Mark
		same = reflect.DeepEqual(&marked, e)
	}
	// Not for a page: its next command names the mark it sent.
	if same && keepMark {
		e.Mark = stored.Mark
	}
	// The same content is taken whatever was seen, and its mark kept: the sender's next command
	// names it.
	if !same && !holds(stored, was) {
		return change{}, refuse(Changed)
	}
	done := change{before: stored, after: e, changed: !same || stored.Mark != e.Mark}
	if !done.changed {
		return done, nil
	}
	food, err := json.Marshal(e.Food)
	if err != nil {
		return change{}, err
	}
	planned, err := json.Marshal(e.Planned)
	if err != nil {
		return change{}, err
	}
	_, err = t.ExecContext(ctx, `INSERT INTO eaten (person_id, id, date, slot, mark, state, dish_id, name, portion, food, planned)
		VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
		ON CONFLICT (person_id, id) DO UPDATE SET mark = excluded.mark, state = excluded.state,
			dish_id = excluded.dish_id, name = excluded.name, portion = excluded.portion,
			food = excluded.food, planned = excluded.planned`,
		t.actor.id, e.ID, e.Date, e.Slot, e.Mark, e.State, e.Dish, e.Name, e.Portion, string(food), string(planned))
	return done, err
}

// holds reports whether the record is the one the sender saw, nil and null for none.
func holds(stored *Eaten, was *string) bool {
	if stored == nil || was == nil {
		return stored == nil && was == nil
	}
	return stored.Mark == *was
}

// removeEaten clears a record of the acting person. One already gone is left so.
func removeEaten(ctx context.Context, t *transaction, args json.RawMessage) (change, error) {
	a, err := decode[struct {
		ID   string  `json:"id"`
		Date string  `json:"date"`
		Was  *string `json:"was"`
	}](args)
	if err != nil {
		return change{}, err
	}
	if !t.recordable(a.Date) {
		return change{}, refuse(Invalid)
	}
	stored, err := readRecord(ctx, t, a.ID)
	if err != nil || stored == nil {
		return change{before: stored, after: (*Eaten)(nil)}, err
	}
	if stored.Date != a.Date {
		return change{}, refuse(Invalid)
	}
	if !holds(stored, a.Was) {
		return change{}, refuse(Changed)
	}
	_, err = t.ExecContext(ctx, "DELETE FROM eaten WHERE person_id = ? AND id = ?", t.actor.id, a.ID)
	return change{before: stored, after: (*Eaten)(nil), changed: true}, err
}

// recordable reports whether what was eaten on this date may be changed: today or a day sent
// before it.
func (t *transaction) recordable(date string) bool {
	_, err := time.Parse(dateLayout, date)
	return err == nil && date >= addDays(t.today, -daysShown) && date <= t.today
}

// checkEaten tidies a record as sent and refuses one the rules cannot keep.
func checkEaten(ctx context.Context, t *transaction, e *Eaten) error {
	ok := t.recordable(e.Date) && dishID.MatchString(e.Mark) &&
		(e.State == StateEaten || e.State == StateSkipped) && slices.Contains(portions, e.Portion)
	// An id without a colon is never a meal's.
	if e.Slot == nil {
		ok = ok && dishID.MatchString(e.ID) && e.State == StateEaten && e.Planned == nil
	} else {
		ok = ok && slices.Contains(slots, *e.Slot) && e.ID == e.Date+":"+*e.Slot
	}
	named := func(s string, least int) {
		n := utf8.RuneCountInString(s)
		ok = ok && n >= least && n <= longestDishName
	}
	figure := func(v *float64) { ok = ok && (v == nil || *v >= 0 && *v <= mostFigure) }

	e.Name = oneSpaced(e.Name)
	if e.State == StateSkipped {
		named(e.Name, 0)
		ok = ok && e.Food == nil
	} else {
		named(e.Name, 1)
		ok = ok && e.Food != nil
	}
	dishes := []*string{e.Dish}
	if p := e.Planned; p != nil {
		p.Name = oneSpaced(p.Name)
		named(p.Name, 1)
		figure(p.Kcal)
		dishes = append(dishes, &p.Dish)
	}
	if f := e.Food; f != nil {
		if f.Vitamins == nil {
			f.Vitamins = map[string]float64{}
		}
		for _, v := range []*float64{f.Kcal, f.Protein, f.Fibre, f.Fat, f.Carb} {
			figure(v)
		}
		ok = ok && len(f.Vitamins) <= mostVitamins
		for key, v := range f.Vitamins {
			n := utf8.RuneCountInString(key)
			ok = ok && n >= 1 && n <= longestVitamin
			figure(&v)
		}
		if e.Dish == nil { // typed in: a rough size is all that is known
			ok = ok && f.Kcal != nil && slices.Contains(roughKcal, *f.Kcal) && e.Portion == 1 &&
				f.Protein == nil && f.Fibre == nil && f.Fat == nil && f.Carb == nil && len(f.Vitamins) == 0
		}
	}
	if !ok {
		return refuse(Invalid)
	}
	for _, id := range dishes {
		if id != nil {
			if _, err := readDish(ctx, t, *id); err != nil {
				return err
			}
		}
	}
	return nil
}

const selectEaten = `SELECT id, date, slot, mark, state, dish_id, name, portion, food, planned FROM eaten
	WHERE person_id = ?`

func scanEaten(r interface{ Scan(...any) error }) (Eaten, error) {
	var e Eaten
	var food, planned []byte
	err := r.Scan(&e.ID, &e.Date, &e.Slot, &e.Mark, &e.State, &e.Dish, &e.Name, &e.Portion, &food, &planned)
	if err != nil {
		return Eaten{}, err
	}
	return e, errors.Join(json.Unmarshal(food, &e.Food), json.Unmarshal(planned, &e.Planned))
}

// readRecord gives the acting person's record of an id, nil where they have none.
func readRecord(ctx context.Context, t *transaction, id string) (*Eaten, error) {
	e, err := scanEaten(t.QueryRowContext(ctx, selectEaten+" AND id = ?", t.actor.id, id))
	if errors.Is(err, sql.ErrNoRows) {
		return nil, nil
	}
	if err != nil {
		return nil, err
	}
	return &e, nil
}

// eatenSnapshot gives the acting person's own records of the days sent up to today, each day's
// meals in order and then its extras in the order they were made, which their rowids keep.
func eatenSnapshot(ctx context.Context, t *transaction, s *Snapshot) error {
	rows, err := t.QueryContext(ctx, selectEaten+` AND date BETWEEN ? AND ?
		ORDER BY date, CASE slot WHEN ? THEN 0 WHEN ? THEN 1 WHEN ? THEN 2 ELSE 3 END, rowid`,
		t.actor.id, s.DaysFrom, s.Today, SlotBreakfast, SlotMain, SlotOther)
	if err != nil {
		return err
	}
	defer func() { _ = rows.Close() }()
	s.Eaten = []Eaten{}
	for rows.Next() {
		e, err := scanEaten(rows)
		if err != nil {
			return err
		}
		s.Eaten = append(s.Eaten, e)
	}
	return rows.Err()
}
