package planner

import (
	"context"
	"encoding/json"
	"slices"
)

var fillCommands = map[string]command{"plan.fill": fillPlan}

// fillPlan gives a breakfast, a main and an other to each of the dates, none of them past, that has no
// meal. Its After lists what it placed. A day with any meal is left as it is.
func fillPlan(ctx context.Context, t *transaction, args json.RawMessage) (change, error) {
	a, err := decode[struct {
		Dates []string `json:"dates"`
	}](args)
	if err != nil {
		return change{}, err
	}
	// No more than the days sent can be asked for, each once or more.
	if len(a.Dates) > 2*daysShown+1 || slices.ContainsFunc(a.Dates, func(d string) bool { return d < t.today || !t.plannable(d) }) {
		return change{}, refuse(Invalid)
	}
	slices.Sort(a.Dates)

	var empty []string
	for _, date := range slices.Compact(a.Dates) {
		var planned bool
		err := t.QueryRowContext(ctx, "SELECT EXISTS (SELECT 1 FROM meal WHERE date = ?)", date).Scan(&planned)
		if err != nil {
			return change{}, err
		}
		if !planned {
			empty = append(empty, date)
		}
	}
	placed := []Placed{}
	if len(empty) == 0 {
		return change{before: []Placed{}, after: placed}, nil
	}

	dishes, err := readDishes(ctx, t)
	if err != nil {
		return change{}, err
	}
	never, err := readNever(ctx, t)
	if err != nil {
		return change{}, err
	}
	dishes = slices.DeleteFunc(dishes, func(d Dish) bool { return d.Removed || never[d.ID] })
	used, err := lastUses(ctx, t)
	if err != nil {
		return change{}, err
	}

	for _, date := range empty {
		onDate := map[string]bool{}
		for _, slot := range slots {
			var best *Dish
			// One not yet on the day, then the one whose latest day is furthest back, unused first: that
			// also keeps a dish from coming again within weeks while another can be had. Ties keep the
			// name order.
			for i, d := range dishes {
				suits := len(d.Suits) == 0 || slices.Contains(d.Suits, slot)
				if suits && (best == nil || onDate[best.ID] && !onDate[d.ID] ||
					onDate[best.ID] == onDate[d.ID] && used[d.ID] < used[best.ID]) {
					best = &dishes[i]
				}
			}
			if best == nil {
				continue
			}
			if err := writeMeal(ctx, t, date, slot, best.ID); err != nil {
				return change{}, err
			}
			onDate[best.ID] = true
			used[best.ID] = max(used[best.ID], date)
			best.NewToYou = best.NewToYou && date >= t.today
			placed = append(placed, Placed{Date: date, Slot: slot, Dish: best})
		}
	}
	if len(placed) == 0 {
		return change{}, refuse(NoDishes)
	}
	return change{before: []Placed{}, after: placed, changed: true}, nil
}

// Each dish's latest date is one step into the index, however long the history.
const selectLastUses = `SELECT id, coalesce((SELECT max(date) FROM meal WHERE meal.dish_id = dish.id), '') FROM dish`

// lastUses gives each dish the latest date it is on, past or to come, empty for none.
func lastUses(ctx context.Context, t *transaction) (map[string]string, error) {
	rows, err := t.QueryContext(ctx, selectLastUses)
	if err != nil {
		return nil, err
	}
	defer func() { _ = rows.Close() }()
	last := map[string]string{}
	for rows.Next() {
		var dish, date string
		if err := rows.Scan(&dish, &date); err != nil {
			return nil, err
		}
		last[dish] = date
	}
	return last, rows.Err()
}
