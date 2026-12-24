package planner

import (
	"context"
	"slices"
	"testing"
)

// planned gives the meals of a date as "slot=dish".
func (f *fixture) planned(t *testing.T, date string) []string {
	t.Helper()
	got := []string{}
	for _, day := range f.see(t, context.Background(), alex).Days {
		if day.Date == date {
			for _, m := range day.Meals {
				got = append(got, m.Slot+"="+m.Dish)
			}
		}
	}
	return got
}

func TestMealPutIsRefusedWhenTheSlotNoLongerHoldsWhatItWas(t *testing.T) {
	t.Parallel()
	f := newFixture(t)
	f.addDish(t, "soup", "")
	f.addDish(t, "pie", "")
	const slot = `{"date":"2030-03-14","slot":"main",`
	f.mustDo(t, alex, "meal.put", slot+`"dish":"soup","was":null}`)

	for _, was := range []string{`null`, `"pie"`} {
		if _, err := f.do(sam, "meal.put", slot+`"dish":"pie","was":`+was+`}`); code(err) != Changed {
			t.Errorf("was %s: %v", was, err)
		}
	}
	r := f.mustDo(t, sam, "meal.put", slot+`"dish":"pie","was":"soup"}`)
	before, after := r.Before.(Placed), r.After.(Placed)
	if before.Dish.ID != "soup" || after.Dish.ID != "pie" || after.Date != "2030-03-14" || after.Slot != SlotMain {
		t.Errorf("before %+v, after %+v", before, after)
	}
	f.mustDo(t, alex, "meal.put", slot+`"dish":null,"was":"pie"}`)
	if got := f.planned(t, "2030-03-14"); len(got) != 0 {
		t.Errorf("left %v", got)
	}
}

func TestMealPutKeepsToTheTwoWeeksEitherSideOfToday(t *testing.T) {
	t.Parallel()
	f := newFixture(t)
	f.addDish(t, "soup", "")
	for args, want := range map[string]Code{
		`{"date":"2030-02-27","slot":"main","dish":"soup"}`:    "",
		`{"date":"2030-03-27","slot":"main","dish":"soup"}`:    "",
		`{"date":"2030-02-26","slot":"main","dish":"soup"}`:    Invalid,
		`{"date":"2030-03-28","slot":"main","dish":"soup"}`:    Invalid,
		`{"date":"tomorrow","slot":"main","dish":"soup"}`:      Invalid,
		`{"date":"2030-03-14","slot":"supper","dish":"soup"}`:  Invalid,
		`{"date":"2030-03-14","slot":"main","dish":"nothing"}`: NotFound,
	} {
		if _, err := f.do(alex, "meal.put", args); code(err) != want {
			t.Errorf("%s: %v", args, err)
		}
	}
}

func TestMealPutByHandSaysWhichMealsADishSuits(t *testing.T) {
	t.Parallel()
	f := newFixture(t)
	f.addDish(t, "eggs", `,"suits":["other"]`)
	f.mustDo(t, sam, "taste.set", `{"dish":"eggs","mark":"never"}`)
	f.mustDo(t, alex, "meal.put", `{"date":"2030-03-14","slot":"other","dish":"eggs"}`)
	f.mustDo(t, alex, "meal.put", `{"date":"2030-03-14","slot":"breakfast","dish":"eggs"}`)

	if got := f.dishSeen(t, "eggs").Suits; !slices.Equal(got, []string{SlotBreakfast, SlotOther}) {
		t.Errorf("suits %v", got)
	}
	if got := f.planned(t, "2030-03-14"); !slices.Equal(got, []string{"breakfast=eggs", "other=eggs"}) {
		t.Errorf("planned %v", got)
	}
}

func TestTotalOfADayRoundsEachMealAsThePageDoesAndMarksAMissingFigure(t *testing.T) {
	t.Parallel()
	n := func(v float64) *float64 { return &v }
	s := Snapshot{
		Days: []Day{{Date: "2030-03-13", Meals: []Meal{{SlotBreakfast, "a"}, {SlotMain, "a"}}},
			{Date: "2030-03-14", Meals: []Meal{{SlotMain, "a"}, {SlotOther, "bare"}}}},
		Dishes: []Dish{
			{ID: "a", Kcal: n(100.5), Protein: n(10.4), Fibre: n(2.5), Fat: n(1.25), Carb: n(3.5)},
			{ID: "bare", Removed: true, Kcal: n(50)},
		},
	}

	if got, want := DayTotals(s, "2030-03-13"), (Totals{Meals: 2, Kcal: 202, Protein: 20, Fibre: 6, Fat: 2, Carb: 8}); got != want {
		t.Errorf("%+v", got)
	}
	want := Totals{Meals: 2, Kcal: 151, Protein: 10, Fibre: 3, Fat: 1, Carb: 4, Missing: true}
	if got := DayTotals(s, "2030-03-14"); got != want {
		t.Errorf("%+v", got)
	}
}

// replaced puts pie over a borscht that suits no meal in particular, under the command id "put".
func replaced(t *testing.T) *fixture {
	t.Helper()
	f := newFixture(t)
	f.addDish(t, "borscht", "")
	f.mustDo(t, alex, "plan.fill", `{"dates":["2030-03-14"]}`)
	f.addDish(t, "pie", `,"suits":["other"]`)
	put := Command{ID: "put", Type: "meal.put",
		Args: []byte(`{"date":"2030-03-14","slot":"main","dish":"pie","was":"borscht"}`)}
	if _, err := f.Do(context.Background(), alex, put); err != nil {
		t.Fatal(err)
	}
	return f
}

const undone = `{"date":"2030-03-14","slot":"main","dish":"borscht","was":"pie","undo":{"of":"put","suits":["other"]}}`

func TestUndoingAMealPutLeavesBothDishesSuitingWhatTheyDid(t *testing.T) {
	t.Parallel()
	f := replaced(t)
	f.mustDo(t, alex, "meal.put", undone)

	if got := f.planned(t, "2030-03-14"); !slices.Contains(got, "main=borscht") {
		t.Errorf("planned %v", got)
	}
	if got := f.dishSeen(t, "borscht").Suits; len(got) != 0 {
		t.Errorf("borscht suits %v", got)
	}
	if got := f.dishSeen(t, "pie").Suits; !slices.Equal(got, []string{SlotOther}) {
		t.Errorf("pie suits %v", got)
	}
}

func TestUndoingAMealPutKeepsTheMealsSomebodyElseGaveTheDishSince(t *testing.T) {
	t.Parallel()
	f := replaced(t)
	f.mustDo(t, sam, "dish.update", `{"id":"pie","suits":["breakfast","main","other"]}`)
	f.mustDo(t, alex, "meal.put", undone)

	if got := f.dishSeen(t, "pie").Suits; !slices.Equal(got, []string{SlotBreakfast, SlotMain, SlotOther}) {
		t.Errorf("pie suits %v", got)
	}
	if got := f.planned(t, "2030-03-14"); !slices.Contains(got, "main=borscht") {
		t.Errorf("planned %v", got)
	}
}

func TestUndoingAPutOnAnEmptyMealEmptiesItAndTeachesNothing(t *testing.T) {
	t.Parallel()
	f := newFixture(t)
	f.addDish(t, "pie", "")
	put := Command{ID: "put", Type: "meal.put", Args: []byte(`{"date":"2030-03-14","slot":"main","dish":"pie"}`)}
	if _, err := f.Do(context.Background(), alex, put); err != nil {
		t.Fatal(err)
	}
	f.mustDo(t, alex, "meal.put", `{"date":"2030-03-14","slot":"main","dish":null,"was":"pie","undo":{"of":"put","suits":[]}}`)

	if got := f.planned(t, "2030-03-14"); len(got) != 0 {
		t.Errorf("planned %v", got)
	}
	if got := f.dishSeen(t, "pie").Suits; len(got) != 0 {
		t.Errorf("pie suits %v", got)
	}
}

// The put was refused, so what is on the meal now is somebody else's doing.
func TestUndoingAPutThatNeverTookEffectIsRefused(t *testing.T) {
	t.Parallel()
	f := newFixture(t)
	f.addDish(t, "soup", "")
	f.addDish(t, "pie", "")
	f.mustDo(t, sam, "meal.put", `{"date":"2030-03-14","slot":"main","dish":"pie"}`)

	_, err := f.do(alex, "meal.put", `{"date":"2030-03-14","slot":"main","dish":"soup","was":"pie","undo":{"of":"lost"}}`)
	if code(err) != Changed {
		t.Errorf("got %v", err)
	}
}
