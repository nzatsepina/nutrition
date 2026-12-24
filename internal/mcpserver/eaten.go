package mcpserver

import (
	"context"
	"crypto/rand"
	"encoding/json"
	"fmt"
	"math"
	"slices"
	"strconv"
	"time"

	"github.com/nzatsepina/nutrition/internal/planner"
)

// The ways a meal can have gone.
const (
	atePlanned = "planned"
	ateElse    = "something_else"
	ateNot     = "skipped"
)

var sizes = map[string]float64{"small": 300, "medium": 600, "large": 900}

type food struct {
	Dish    string  `json:"dish,omitempty" jsonschema:"a saved dish's id, from list_dishes; or give name and size"`
	Name    string  `json:"name,omitempty" jsonschema:"food that is no saved dish, in the person's words, at most 120 characters; with size"`
	Size    string  `json:"size,omitempty" jsonschema:"with name, a rough size: small (300 kcal), medium (600) or large (900)"`
	Portion float64 `json:"portion,omitempty" jsonschema:"portions of a dish eaten: 0.5, 0.75, 1 (when left out), 1.5 or 2; none with name"`
}

type mealEaten struct {
	Date string `json:"date" jsonschema:"YYYY-MM-DD, today or one of the 14 days before it"`
	Slot string `json:"slot" jsonschema:"breakfast, main or other: main is the evening meal on weekdays and the midday meal at weekends, other the reverse"`
	Ate  string `json:"ate" jsonschema:"planned (ate what was planned), something_else (with dish, or name and size) or skipped"`
	food
	Replaces string `json:"replaces,omitempty" jsonschema:"only to write over a record: its mark, once the person agreed"`
}

type extraEaten struct {
	Date string `json:"date" jsonschema:"YYYY-MM-DD, today or one of the 14 days before it"`
	ID   string `json:"id,omitempty" jsonschema:"only to change an extra already recorded: its id from read_eaten"`
	food
	Replaces string `json:"replaces,omitempty" jsonschema:"with id: that record's mark, once the person agreed to change it"`
}

type cleared struct {
	ID       string `json:"id" jsonschema:"the record's id, from read_eaten"`
	Replaces string `json:"replaces,omitempty" jsonschema:"the record's mark, once the person agreed to clear it"`
}

const (
	eatenLimits = "A portion is 0.5, 0.75, 1, 1.5 or 2. Food that is no saved dish needs a name of at most 120 characters " +
		"and a size, small, medium or large, and takes no portion."
	noPlan = "Nothing is planned for that meal, so there is nothing to record it against. Record what was eaten with record_extra."
)

// dated refuses a date nothing eaten is kept for.
func (v view) dated(date string) error {
	if _, err := time.Parse(dateLayout, date); err != nil || date < v.DaysFrom || date > v.Today {
		return refuse(planner.Invalid, "What was eaten is kept for today and the 14 days before it, "+v.DaysFrom+" to "+
			v.Today+", written YYYY-MM-DD. Nothing can be recorded on a day ahead.")
	}
	return nil
}

// record is the signed-in person's own, nil where they have none of that id.
func (v view) record(id string) *planner.Eaten {
	i := slices.IndexFunc(v.Eaten, func(e planner.Eaten) bool { return e.ID == id })
	if i < 0 {
		return nil
	}
	return &v.Eaten[i]
}

// figures are energy, protein, fibre, fat and carbohydrate, each nil where it is not known.
type figures [5]*float64

// portions rounds each figure as the page does, per meal before anything is added up.
func portions(portion float64, of ...*float64) (out figures) {
	for i, v := range of {
		if v != nil {
			n := math.Round(*v * portion)
			out[i] = &n
		}
	}
	return out
}

func recorded(e planner.Eaten) figures {
	if f := e.Food; e.State == planner.StateEaten && f != nil {
		return portions(e.Portion, f.Kcal, f.Protein, f.Fibre, f.Fat, f.Carb)
	}
	zero := 0.0
	return portions(1, &zero, &zero, &zero, &zero, &zero)
}

func (f figures) lacks() bool { return slices.Contains(f[:], nil) }

// leavesOpen reports whether an energy figure unknown on either side hides how far a record is from
// the plan. A dish eaten as planned is no difference even where neither side knows it.
func leavesOpen(e planner.Eaten, kcal *float64) bool {
	p := e.Planned
	if p == nil || p.Kcal != nil {
		return kcal == nil
	}
	return kcal != nil || e.State != planner.StateEaten || e.Portion != 1 || e.Dish == nil || *e.Dish != p.Dish
}

type sums struct {
	Kcal    float64 `json:"kcal"`
	Protein float64 `json:"protein"`
	Fibre   float64 `json:"fibre"`
	Fat     float64 `json:"fat"`
	Carb    float64 `json:"carb"`
}

func sumsOf(of []figures) sums {
	var total [5]float64
	for _, f := range of {
		for i, v := range f {
			if v != nil {
				total[i] += *v
			}
		}
	}
	return sums{total[0], total[1], total[2], total[3], total[4]}
}

type eatenDay struct {
	Date    string          `json:"date"`
	Weekday string          `json:"weekday"`
	Records []planner.Eaten `json:"records"`
	// Eaten is what was recorded; NotMarked the planned meals that have no record.
	Eaten       sums    `json:"eaten"`
	NotMarked   sums    `json:"notMarked"`
	PlannedKcal float64 `json:"plannedKcal"`
	// Difference is eaten and notMarked together, less plannedKcal; nil where that is not known or
	// there is no planned figure to compare with.
	Difference *float64 `json:"difference"`
	// Missing is true when something counted here lacks a figure, which then adds nothing.
	Missing  bool   `json:"missing"`
	Unmarked []meal `json:"unmarked"`
	Complete bool   `json:"complete"`
	Rough    bool   `json:"roughEstimate,omitempty"`

	meals int
	had   []figures
}

// eaten adds up a day by the page's rules: a record wins over the plan, and extras count.
func (v view) eaten(date time.Time) eatenDay {
	d := v.day(date)
	out := eatenDay{Date: d.Date, Weekday: d.Weekday, Records: []planner.Eaten{}, Unmarked: []meal{}}
	var had, left []figures
	marked := map[string]bool{}
	open := false
	for _, e := range v.Eaten {
		if e.Date != out.Date {
			continue
		}
		out.Records = append(out.Records, e)
		f := recorded(e)
		had = append(had, f)
		out.Missing = out.Missing || f.lacks() || e.Planned != nil && e.Planned.Kcal == nil
		open = open || leavesOpen(e, f[0])
		out.Rough = out.Rough || e.State == planner.StateEaten && e.Dish == nil
		if e.Slot == nil {
			continue
		}
		marked[*e.Slot] = true
		out.meals++
		if p := e.Planned; p != nil && p.Kcal != nil {
			out.PlannedKcal += math.Round(*p.Kcal)
		}
	}
	for _, m := range d.Meals {
		if marked[m.Slot] {
			continue
		}
		dish, _ := v.dish(m.Dish.ID)
		f := portions(1, dish.Kcal, dish.Protein, dish.Fibre, dish.Fat, dish.Carb)
		left = append(left, f)
		out.Missing = out.Missing || f.lacks()
		out.Unmarked = append(out.Unmarked, m)
		out.meals++
		if f[0] != nil {
			out.PlannedKcal += *f[0]
		}
	}
	out.had = had
	out.Eaten, out.NotMarked = sumsOf(had), sumsOf(left)
	if !open && out.PlannedKcal > 0 {
		difference := out.Eaten.Kcal + out.NotMarked.Kcal - out.PlannedKcal
		out.Difference = &difference
	}
	out.Complete = out.meals > 0 && len(left) == 0
	return out
}

type average struct {
	Kcal    *float64 `json:"kcal"`
	Protein *float64 `json:"protein"`
	Fibre   *float64 `json:"fibre"`
	Fat     *float64 `json:"fat"`
	Carb    *float64 `json:"carb"`
	// Days is how many complete days it is over, Of how many days had meals.
	Days int `json:"days"`
	Of   int `json:"of"`
}

// averageOf takes each figure over the complete days that know it.
func averageOf(days []eatenDay) average {
	var out average
	var total, known [5]float64
	for _, d := range days {
		if d.meals == 0 {
			continue
		}
		out.Of++
		if !d.Complete {
			continue
		}
		out.Days++
		e := d.Eaten
		for i, v := range []float64{e.Kcal, e.Protein, e.Fibre, e.Fat, e.Carb} {
			if slices.ContainsFunc(d.had, func(f figures) bool { return f[i] != nil }) {
				total[i] += v
				known[i]++
			}
		}
	}
	for i, to := range []**float64{&out.Kcal, &out.Protein, &out.Fibre, &out.Fat, &out.Carb} {
		if known[i] > 0 {
			n := math.Round(total[i] / known[i])
			*to = &n
		}
	}
	return out
}

func orNull(s string) *string {
	if s == "" {
		return nil
	}
	return &s
}

// recordedAs says in words what a record holds.
func recordedAs(e planner.Eaten) string {
	switch {
	case e.State == planner.StateSkipped:
		return "skipped"
	case e.Dish == nil:
		return fmt.Sprintf("eaten: %q, typed in", e.Name)
	}
	unit := "portion"
	if e.Portion > 1 {
		unit = "portions"
	}
	return fmt.Sprintf("eaten: %s %s of %q", strconv.FormatFloat(e.Portion, 'f', -1, 64), unit, e.Name)
}

// recordTaken refuses a write over a record that was not named, saying what is there.
func (h *household) recordTaken(ctx context.Context, id string) error {
	v, err := h.view(ctx)
	if err != nil {
		return err
	}
	out := &refusal{Code: planner.Changed,
		Message: "Nothing was changed: there is no record there now. Read it again, and leave replaces out."}
	if e := v.record(id); e != nil {
		out.Record = e
		out.Message = fmt.Sprintf("Nothing was changed: it is recorded already on %s, %s. Ask the person before writing "+
			"over or clearing it, then send replaces %q.", e.Date, recordedAs(*e), e.Mark)
	}
	return out
}

func (h *household) change(ctx context.Context, kind, id string, args map[string]any) (changed, error) {
	r, err := h.do(ctx, kind, args)
	if err != nil {
		if refused, ok := refusalOf(err); ok && refused.Code == planner.Changed {
			return changed{}, h.recordTaken(ctx, id)
		}
		return changed{}, otherwise(err, planner.Invalid, eatenLimits)
	}
	out := answer(r, "Nothing changed: it was already so.")
	if e, _ := r.After.(*planner.Eaten); e != nil && r.Changed && e.State == planner.StateEaten && e.Dish == nil {
		out.Note = "Food typed in is a rough estimate of its energy only, with no protein, fibre or vitamins. Tell the person."
	}
	return out, nil
}

// put writes a record of f, eaten or skipped, over stored, which is nil for a new one. planned is
// the dish of the meal, empty for an extra.
func (h *household) put(ctx context.Context, id, date string, slot *string, state string, f food,
	stored *planner.Eaten, planned, replaces string,
) (any, error) {
	args := map[string]any{"id": id, "date": date, "slot": slot, "mark": rand.Text(), "state": state,
		"portion": f.Portion, "was": orNull(replaces)}
	switch {
	case state != planner.StateEaten:
	case f.Dish != "" && f.Name == "" && f.Size == "":
		// A record keeps a dish the household has removed since; a new choice may not be one.
		kept := f.Dish == planned || stored != nil && stored.Dish != nil && *stored.Dish == f.Dish
		if !kept {
			if err := h.saved(ctx, f.Dish); err != nil {
				return nil, err
			}
		}
		args["dish"] = f.Dish
	case f.Dish == "" && f.Name != "" && sizes[f.Size] != 0:
		args["name"], args["kcal"] = f.Name, sizes[f.Size]
	default:
		return nil, refuse(planner.Invalid, "Give either dish, or name and size (small, medium or large).")
	}
	return h.change(ctx, "claude.eaten.put", id, args)
}

func (h *household) recordMeal(ctx context.Context, in mealEaten, _ json.RawMessage) (any, error) {
	v, err := h.view(ctx)
	if err != nil {
		return nil, err
	}
	if err := v.dated(in.Date); err != nil {
		return nil, err
	}
	if !slices.Contains([]string{planner.SlotBreakfast, planner.SlotMain, planner.SlotOther}, in.Slot) {
		return nil, refuse(planner.Invalid, "slot is breakfast, main or other.")
	}
	id := in.Date + ":" + in.Slot
	stored := v.record(id)
	// What a record was planned as stays with it, whatever the plan holds since.
	var dish string
	if stored != nil && stored.Planned != nil {
		dish = stored.Planned.Dish
	} else {
		date, err := time.Parse(dateLayout, in.Date)
		if err != nil {
			return nil, err
		}
		for _, m := range v.day(date).Meals {
			if m.Slot == in.Slot {
				dish = m.Dish.ID
			}
		}
	}
	if dish == "" && stored == nil {
		return nil, refuse(planner.NotFound, noPlan)
	}
	state, f := planner.StateEaten, in.food
	switch in.Ate {
	case atePlanned:
		if f.Dish != "" || f.Name != "" || f.Size != "" {
			return nil, refuse(planner.Invalid, "With ate planned give no dish, name or size; for other food use something_else.")
		}
		if dish == "" {
			return nil, refuse(planner.NotFound, noPlan)
		}
		f.Dish = dish
	case ateElse:
	case ateNot:
		if f != (food{}) {
			return nil, refuse(planner.Invalid, "A skipped meal takes no dish, name, size or portion.")
		}
		state = planner.StateSkipped
	default:
		return nil, refuse(planner.Invalid, "ate is planned, something_else or skipped.")
	}
	return h.put(ctx, id, in.Date, &in.Slot, state, f, stored, dish, in.Replaces)
}

func (h *household) recordExtra(ctx context.Context, in extraEaten, _ json.RawMessage) (any, error) {
	v, err := h.view(ctx)
	if err != nil {
		return nil, err
	}
	if err := v.dated(in.Date); err != nil {
		return nil, err
	}
	id, stored := in.ID, v.record(in.ID)
	switch {
	case id == "":
		id = rand.Text()
	case stored == nil:
		return nil, refuse(planner.NotFound, "There is no extra with that id. Use one read_eaten gives, or leave id out for a new one.")
	case stored.Slot != nil:
		return nil, refuse(planner.Invalid, "That id is a meal's: change it with record_meal.")
	case stored.Date != in.Date:
		return nil, refuse(planner.Invalid, "That extra is on "+stored.Date+": give that date. To move it, clear it and record it again.")
	}
	return h.put(ctx, id, in.Date, nil, planner.StateEaten, in.food, stored, "", in.Replaces)
}

func (h *household) clearEaten(ctx context.Context, in cleared, _ json.RawMessage) (any, error) {
	v, err := h.view(ctx)
	if err != nil {
		return nil, err
	}
	stored := v.record(in.ID)
	if stored == nil {
		return changed{Note: "Nothing changed: there is no record with that id in today and the 14 days before it."}, nil
	}
	return h.change(ctx, "eaten.remove", in.ID, map[string]any{"id": in.ID, "date": stored.Date, "was": orNull(in.Replaces)})
}

func (h *household) eatenTools() {
	add(h, "read_eaten", reading(), "What the signed-in person ate, from today or up to 14 days back, which only they see: for each "+
		"day the records with their ids and marks, the totals eaten and of planned meals not marked yet, the planned energy, the "+
		"difference from it, the meals not marked, and whether all are; and the average over the days with every planned meal "+
		"marked. A meal not marked is not eaten. An unknown figure counts as 0, and missing says a day has one; the difference "+
		"is null where unknown energy leaves it open or no energy was planned. Food typed in is a rough estimate: say so.",
		func(ctx context.Context, in struct {
			From string `json:"from" jsonschema:"YYYY-MM-DD, today or one of the 14 days before it"`
			To   string `json:"to,omitempty" jsonschema:"the last day of a range, YYYY-MM-DD; from alone when left out"`
		}, _ json.RawMessage) (any, error) {
			v, err := h.view(ctx)
			if err != nil {
				return nil, err
			}
			if in.To == "" {
				in.To = in.From
			}
			if err := v.dated(in.From); err != nil {
				return nil, err
			}
			if err := v.dated(in.To); err != nil {
				return nil, err
			}
			from, err := time.Parse(dateLayout, in.From)
			if err != nil {
				return nil, err
			}
			if in.To < in.From {
				return nil, refuse(planner.Invalid, "to is the last day of the range, not before from.")
			}
			days := []eatenDay{}
			for d := from; d.Format(dateLayout) <= in.To; d = d.AddDate(0, 0, 1) {
				days = append(days, v.eaten(d))
			}
			return struct {
				Today   string          `json:"today"`
				Targets planner.Targets `json:"targets"`
				Days    []eatenDay      `json:"days"`
				Average average         `json:"average"`
			}{v.Today, v.targets(), days, averageOf(days)}, nil
		})

	add(h, "record_meal", changing(true, true), "Record how one of the signed-in person's meals went, today or up to 14 days back: "+
		"eaten as planned, something else, or skipped. Only they see it; the plan, the kitchen and the shopping list do not change. "+
		"A meal recorded already is refused unless replaces names it: ask the person before replacing.", h.recordMeal)
	add(h, "record_extra", changing(true, false), "Record something the signed-in person ate beside the meals, or change one recorded "+
		"by its id; ask the person before replacing what it holds. Only they see it; the plan, the kitchen and the shopping list do not change.",
		h.recordExtra)
	add(h, "clear_eaten", changing(true, true), "Take away a record of what the signed-in person ate, so that the meal is not marked "+
		"or the extra is gone. Ask the person first.", h.clearEaten)
}
