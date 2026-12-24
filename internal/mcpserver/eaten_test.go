package mcpserver

import (
	"maps"
	"slices"
	"strings"
	"testing"

	"github.com/nzatsepina/nutrition/internal/planner"
)

type dayEaten struct {
	Date                    string
	Records                 []planner.Eaten
	Eaten, NotMarked        sums
	PlannedKcal             float64
	Difference              *float64
	Unmarked                []struct{ Slot string }
	Complete, RoughEstimate bool
	Missing                 bool
}

type eatenAnswer struct {
	Days    []dayEaten
	Average average
}

type recordChange = change[*planner.Eaten]

// planDay plans porridge, soup and salad on a date.
func (h *home) planDay(date string) {
	h.t.Helper()
	for slot, dish := range map[string]string{"breakfast": "porridge", "main": "soup", "other": "salad"} {
		h.page(alex, "meal.put", `{"date":"`+date+`","slot":"`+slot+`","dish":"`+dish+`","was":null}`)
	}
}

func TestSkippingAMealIsRecordedAndChangesNothingShared(t *testing.T) {
	t.Parallel()
	h := newHome(t)
	h.threeDishes()
	h.planDay("2030-03-13")
	h.page(alex, "kitchen.create", `{"name":"Lentils","place":"pantry","kind":"count","amount":500,"unit":"g"}`)
	c := h.claude(alex)
	shared := func() (all string) {
		for tool, a := range map[string]any{"read_day": args{"date": "2030-03-13"}, "get_kitchen": nil, "get_shopping_list": nil} {
			text, _ := c.raw(tool, a)
			all += "\n" + tool + " " + text
		}
		return all
	}
	before := shared()

	var got recordChange
	c.ok("record_meal", args{"date": "2030-03-13", "slot": "main", "ate": "skipped"}, &got)
	if got.Before != nil || got.After == nil || got.After.State != "skipped" || got.After.Food != nil || got.After.Name != "Soup" {
		t.Errorf("skipped: %+v", got)
	}
	for _, line := range strings.Split(shared(), "\n") {
		if !strings.Contains(before, line) {
			t.Errorf("recording changed what the household shares: %s, before %s", line, before)
		}
	}
}

func TestARecordIsNotWrittenOverOrClearedUnlessItIsNamed(t *testing.T) {
	t.Parallel()
	h := newHome(t)
	h.threeDishes()
	h.planDay("2030-03-12")
	c := h.claude(alex)
	meal := args{"date": "2030-03-12", "slot": "main", "ate": "planned"}
	var first recordChange
	c.ok("record_meal", meal, &first)

	over := args{"date": "2030-03-12", "slot": "main", "ate": "something_else", "name": "Cake", "size": "small"}
	for _, replaces := range []string{"", "stale"} {
		over["replaces"] = replaces
		r := c.refused("record_meal", over, "changed")
		if r.Error.Record == nil || r.Error.Record.Mark != first.After.Mark || !strings.Contains(r.Error.Message, "Soup") {
			t.Errorf("the refusal does not say what is there: %+v", r)
		}
		c.refused("clear_eaten", args{"id": first.After.ID, "replaces": replaces}, "changed")
	}

	over["replaces"] = first.After.Mark
	var second recordChange
	c.ok("record_meal", over, &second)
	if second.Before == nil || second.Before.Name != "Soup" || second.After.Name != "Cake" || *second.After.Food.Kcal != 300 ||
		second.After.Planned.Name != "Soup" || !strings.Contains(second.Note, "rough") {
		t.Errorf("replaced: %+v", second)
	}
	var gone recordChange
	c.ok("clear_eaten", args{"id": first.After.ID, "replaces": second.After.Mark}, &gone)
	if gone.Before == nil || gone.Before.Name != "Cake" || gone.After != nil {
		t.Errorf("cleared: %+v", gone)
	}
	c.ok("clear_eaten", args{"id": first.After.ID, "replaces": second.After.Mark}, &gone)
	if gone.Before != nil || gone.Note == "" {
		t.Errorf("a second clearing does not say nothing changed: %+v", gone)
	}
}

func TestAnExtraIsAddedAndChangedByItsID(t *testing.T) {
	t.Parallel()
	h := newHome(t)
	h.threeDishes()
	c := h.claude(alex)
	var added, edited recordChange
	c.ok("record_extra", args{"date": "2030-03-13", "name": "Biscuit", "size": "small"}, &added)
	if added.Before != nil || added.After == nil || added.After.Slot != nil {
		t.Fatalf("added: %+v", added)
	}
	id := added.After.ID
	more := args{"date": "2030-03-13", "id": id, "dish": "salad", "portion": 2}
	c.refused("record_extra", more, "changed")
	more["replaces"] = added.After.Mark
	c.ok("record_extra", more, &edited)
	if edited.Before.Name != "Biscuit" || edited.After.ID != id || edited.After.Name != "Salad" || edited.After.Portion != 2 {
		t.Errorf("changed: %+v", edited)
	}
	c.refused("record_extra", args{"date": "2030-03-13", "id": "chosen", "dish": "salad"}, "not-found")
	c.refused("record_extra", args{"date": "2030-03-12", "id": id, "dish": "salad", "replaces": edited.After.Mark}, "invalid")
}

func TestWhatCannotBeRecordedIsRefused(t *testing.T) {
	t.Parallel()
	h := newHome(t)
	h.threeDishes()
	h.planDay("2030-03-13")
	c := h.claude(alex)

	if r := c.refused("record_meal", args{"date": "2030-03-12", "slot": "main", "ate": "skipped"}, "not-found"); !strings.Contains(r.Error.Message, "record_extra") {
		t.Errorf("an empty meal: %+v", r)
	}
	for _, date := range []string{"2030-03-14", "2030-02-26", "yesterday"} {
		for tool, a := range map[string]args{
			"record_meal":  {"date": date, "slot": "main", "ate": "skipped"},
			"record_extra": {"date": date, "dish": "salad"},
			"read_eaten":   {"from": date},
		} {
			if r := c.refused(tool, a, "invalid"); !strings.Contains(r.Error.Message, "14 days") {
				t.Errorf("%s %s: %+v", tool, date, r)
			}
		}
	}
	c.refused("read_eaten", args{"from": "2030-03-13", "to": "2030-03-12"}, "invalid")
	for _, more := range []args{
		{"ate": "skipped", "portion": 2}, {"ate": "planned", "dish": "salad"}, {"ate": "something_else"},
		{"ate": "something_else", "name": "Cake"}, {"ate": "something_else", "name": "Cake", "size": "large", "portion": 2},
		{"ate": "something_else", "dish": "salad", "name": "Cake", "size": "large"}, {"ate": "planned", "portion": 3}, {"ate": "much"},
	} {
		a := args{"date": "2030-03-13", "slot": "main"}
		for k, v := range more {
			a[k] = v
		}
		c.refused("record_meal", a, "invalid")
	}
	h.page(alex, "dish.remove", `{"id":"salad"}`)
	c.refused("record_extra", args{"date": "2030-03-13", "dish": "salad"}, "not-found")
	var got eatenAnswer
	c.ok("read_eaten", args{"from": "2030-03-13"}, &got)
	if len(got.Days[0].Records) != 0 {
		t.Errorf("a refusal left a record: %+v", got.Days[0].Records)
	}
}

// A dish removed since it was eaten is still what was planned.
func TestAPastMealOfARemovedDishCanBeMarked(t *testing.T) {
	t.Parallel()
	h := newHome(t)
	h.threeDishes()
	h.planDay("2030-03-12")
	h.page(alex, "dish.remove", `{"id":"soup"}`)
	var got recordChange
	h.claude(alex).ok("record_meal", args{"date": "2030-03-12", "slot": "main", "ate": "planned"}, &got)
	if got.After == nil || got.After.Name != "Soup" {
		t.Errorf("%+v", got)
	}
}

func TestTheTotalsOfWhatWasEatenFollowThePage(t *testing.T) {
	t.Parallel()
	h := newHome(t)
	h.threeDishes() // porridge 300, soup 500 with 20 protein, salad 200
	for _, date := range []string{"2030-03-10", "2030-03-11", "2030-03-13"} {
		h.planDay(date)
	}
	c := h.claude(alex)
	record := func(tool string, a args) { c.ok(tool, a, nil) }
	// The 11th: all marked. Half the porridge, cake for the soup, no salad, and an extra.
	record("record_meal", args{"date": "2030-03-11", "slot": "breakfast", "ate": "planned", "portion": 0.5})
	record("record_meal", args{"date": "2030-03-11", "slot": "main", "ate": "something_else", "name": "Cake", "size": "medium"})
	record("record_meal", args{"date": "2030-03-11", "slot": "other", "ate": "skipped"})
	record("record_extra", args{"date": "2030-03-11", "dish": "salad"})
	// The 12th has nothing planned, and the 13th one meal of three marked.
	record("record_extra", args{"date": "2030-03-12", "dish": "porridge"})
	record("record_meal", args{"date": "2030-03-13", "slot": "main", "ate": "planned"})

	var got eatenAnswer
	c.ok("read_eaten", args{"from": "2030-03-11", "to": "2030-03-13"}, &got)
	full, extra, part := got.Days[0], got.Days[1], got.Days[2]
	if full.Eaten.Kcal != 950 || full.NotMarked.Kcal != 0 || full.PlannedKcal != 1000 || full.Difference == nil || *full.Difference != -50 ||
		!full.Complete || !full.RoughEstimate || full.Eaten.Protein != 0 {
		t.Errorf("the marked day: %+v", full)
	}
	if extra.Complete || extra.Eaten.Kcal != 300 || extra.PlannedKcal != 0 || extra.Difference == nil || *extra.Difference != 300 {
		t.Errorf("the day with nothing planned: %+v", extra)
	}
	unmarked := []string{}
	for _, m := range part.Unmarked {
		unmarked = append(unmarked, m.Slot)
	}
	if part.Complete || part.Eaten.Kcal != 500 || part.Eaten.Protein != 20 || part.NotMarked.Kcal != 500 ||
		part.PlannedKcal != 1000 || part.Difference == nil || *part.Difference != 0 || !slices.Equal(unmarked, []string{"breakfast", "other"}) {
		t.Errorf("the part marked day: %+v", part)
	}
	avg := got.Average
	if avg.Days != 1 || avg.Of != 2 || avg.Kcal == nil || *avg.Kcal != 950 || avg.Protein == nil || *avg.Protein != 0 {
		t.Errorf("average: %+v", avg)
	}
	c.ok("read_eaten", args{"from": "2030-03-10"}, &got)
	if got.Average.Days != 0 || got.Average.Kcal != nil || got.Days[0].NotMarked.Kcal != 1000 {
		t.Errorf("a day never marked: %+v", got)
	}
	// A dish changed since leaves what was recorded as it was.
	c.ok("edit_dish", args{"id": "porridge", "kcal": 900, "was": args{"kcal": 300}}, nil)
	c.ok("read_eaten", args{"from": "2030-03-11"}, &got)
	if d := got.Days[0]; d.Eaten.Kcal != 950 || d.PlannedKcal != 1000 {
		t.Errorf("after the dish changed: %+v", d)
	}
}

func TestNoDifferenceIsGivenWhereAnEnergyFigureIsUnknown(t *testing.T) {
	t.Parallel()
	h := newHome(t)
	h.threeDishes()
	h.dish("mystery", `"name":"Mystery","suits":["main"]`)
	c := h.claude(alex)
	plan := func(date, slot, dish string) {
		h.page(alex, "meal.put", `{"date":"`+date+`","slot":"`+slot+`","dish":"`+dish+`","was":null}`)
	}
	meal := func(date, slot, ate string, more args) {
		a := args{"date": date, "slot": slot, "ate": ate}
		maps.Copy(a, more)
		c.ok("record_meal", a, nil)
	}
	// In turn: an unknown dish for a known one, a known one for an unknown one, more of an unknown
	// one, an unknown one skipped, an unknown extra.
	plan("2030-03-05", "main", "soup")
	meal("2030-03-05", "main", "something_else", args{"dish": "mystery"})
	plan("2030-03-06", "main", "mystery")
	meal("2030-03-06", "main", "something_else", args{"dish": "soup"})
	plan("2030-03-07", "main", "mystery")
	meal("2030-03-07", "main", "planned", args{"portion": 2})
	plan("2030-03-08", "main", "mystery")
	meal("2030-03-08", "main", "skipped", nil)
	plan("2030-03-09", "main", "soup")
	c.ok("record_extra", args{"date": "2030-03-09", "dish": "mystery"}, nil)
	// Neither an unknown dish eaten as planned nor one not marked leaves it unknown.
	plan("2030-03-10", "breakfast", "mystery")
	plan("2030-03-10", "main", "soup")
	plan("2030-03-10", "other", "mystery")
	meal("2030-03-10", "breakfast", "planned", nil)
	meal("2030-03-10", "main", "skipped", nil)

	var got eatenAnswer
	c.ok("read_eaten", args{"from": "2030-03-05", "to": "2030-03-10"}, &got)
	for _, d := range got.Days[:5] {
		if d.Difference != nil || !d.Missing {
			t.Errorf("%s: difference %v, missing %v", d.Date, d.Difference, d.Missing)
		}
	}
	if d := got.Days[5]; d.Difference == nil || *d.Difference != -500 || !d.Missing {
		t.Errorf("%s: difference %v, missing %v", d.Date, d.Difference, d.Missing)
	}
}

func TestNothingAPersonAteIsSeenByAnother(t *testing.T) {
	t.Parallel()
	h := newHome(t)
	h.threeDishes()
	h.planDay("2030-03-13")
	theirs := h.claude(sam)
	var meal, extra recordChange
	theirs.ok("record_meal", args{"date": "2030-03-13", "slot": "main", "ate": "something_else", "name": "Zebra", "size": "large"}, &meal)
	theirs.ok("record_extra", args{"date": "2030-03-13", "name": "Walrus", "size": "small"}, &extra)
	c := h.claude(alex)

	var all strings.Builder
	call := func(tool string, a any) {
		text, _ := c.raw(tool, a)
		all.WriteString("\n" + tool + " " + text)
	}
	call("read_eaten", args{"from": "2030-03-01", "to": "2030-03-13"})
	call("clear_eaten", args{"id": extra.After.ID, "replaces": extra.After.Mark})
	call("record_extra", args{"date": "2030-03-13", "id": extra.After.ID, "dish": "salad", "replaces": extra.After.Mark})
	// The same meal under the same id is each person's own: theirs is neither in the way nor named.
	call("record_meal", args{"date": "2030-03-13", "slot": "main", "ate": "planned", "replaces": meal.After.Mark})
	call("clear_eaten", args{"id": meal.After.ID, "replaces": meal.After.Mark})
	call("record_meal", args{"date": "2030-03-13", "slot": "main", "ate": "planned"})
	call("record_meal", args{"date": "2030-03-13", "slot": "main", "ate": "skipped"})
	call("read_day", args{"date": "2030-03-13"})
	for _, private := range []string{"Zebra", "Walrus"} {
		if strings.Contains(all.String(), private) || strings.Contains(h.log.String(), private) {
			t.Errorf("%q has reached another person or the log:\n%s", private, all.String())
		}
	}
	var got eatenAnswer
	theirs.ok("read_eaten", args{"from": "2030-03-13"}, &got)
	if r := got.Days[0].Records; len(r) != 2 || r[0].Name != "Zebra" || r[1].Name != "Walrus" {
		t.Errorf("their own records: %+v", r)
	}
}

func TestRecordingTheSameAgainSaysNothingChanged(t *testing.T) {
	t.Parallel()
	h := newHome(t)
	h.threeDishes()
	h.planDay("2030-03-13")
	c := h.claude(alex)
	for _, a := range []args{
		{"date": "2030-03-13", "slot": "breakfast", "ate": "planned"},
		{"date": "2030-03-13", "slot": "main", "ate": "something_else", "name": "Cake", "size": "small"},
	} {
		var first, again recordChange
		c.ok("record_meal", a, &first)
		c.ok("record_meal", a, &again)
		if again.After == nil || again.After.Mark != first.After.Mark || !strings.HasPrefix(again.Note, "Nothing changed") {
			t.Errorf("%v again: %+v", a["ate"], again)
		}
	}
}
