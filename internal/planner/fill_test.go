package planner

import (
	"context"
	"slices"
	"testing"
	"time"
)

func TestFillLeavesADayWithAnyMealAlone(t *testing.T) {
	t.Parallel()
	f := newFixture(t)
	f.addDish(t, "a", "")
	f.addDish(t, "b", "")
	f.mustDo(t, alex, "meal.put", `{"date":"2030-03-14","slot":"main","dish":"b"}`)
	r := f.mustDo(t, alex, "plan.fill", `{"dates":["2030-03-15","2030-03-14","2030-03-15"]}`)

	if got := f.planned(t, "2030-03-14"); !slices.Equal(got, []string{"main=b"}) {
		t.Errorf("the planned day: %v", got)
	}
	filled := []string{}
	for _, p := range r.After.([]Placed) {
		filled = append(filled, p.Date+" "+p.Slot+" "+p.Dish.ID)
	}
	// "a" has never been used, "b" has. Once both are on the day, the name decides.
	want := []string{"2030-03-15 breakfast a", "2030-03-15 main b", "2030-03-15 other a"}
	if !slices.Equal(filled, want) {
		t.Errorf("filled %v", filled)
	}
}

func TestFillUsesNoDishMarkedNeverRemovedOrUnsuited(t *testing.T) {
	t.Parallel()
	f := newFixture(t)
	f.see(t, context.Background(), alex)
	f.clock = f.clock.Add(time.Minute)
	f.see(t, context.Background(), sam)
	f.see(t, context.Background(), robin)
	f.addDish(t, "a-never", "")
	f.addDish(t, "b-removed", "")
	f.addDish(t, "c-porridge", `,"suits":["breakfast"]`)
	f.addDish(t, "d-any", "")
	f.mustDo(t, sam, "taste.set", `{"dish":"a-never","mark":"never"}`)
	f.mustDo(t, alex, "dish.remove", `{"id":"b-removed"}`)
	f.mustDo(t, alex, "plan.fill", `{"dates":["2030-03-14","2030-03-15"]}`)

	for _, date := range []string{"2030-03-14", "2030-03-15"} {
		for _, meal := range f.planned(t, date) {
			if meal != "breakfast=c-porridge" && meal != "breakfast=d-any" && meal != "main=d-any" && meal != "other=d-any" {
				t.Errorf("%s: %s", date, meal)
			}
		}
		if got := len(f.planned(t, date)); got != 3 {
			t.Errorf("%s has %d meals", date, got)
		}
	}
	// Filling does not teach a dish which meals it suits.
	if got := f.dishSeen(t, "d-any").Suits; len(got) != 0 {
		t.Errorf("suits %v", got)
	}
}

func TestFillPrefersTheDishUsedLongestAgoThenTheName(t *testing.T) {
	t.Parallel()
	f := newFixture(t)
	f.addDish(t, "Apple", "")
	f.addDish(t, "banana", "")
	f.addDish(t, "cherry", "")
	f.addDish(t, "date", "")
	f.addDish(t, "elder", "")
	f.mustDo(t, alex, "meal.put", `{"date":"2030-03-12","slot":"main","dish":"Apple"}`)
	f.mustDo(t, alex, "meal.put", `{"date":"2030-03-01","slot":"main","dish":"banana"}`)
	f.mustDo(t, alex, "meal.put", `{"date":"2030-03-20","slot":"main","dish":"cherry"}`)
	// Placing a dish by hand adds the slot to its suits, and these are to suit any.
	if _, err := f.db.Exec("UPDATE dish SET suits = '[]'"); err != nil {
		t.Fatal(err)
	}
	f.mustDo(t, alex, "plan.fill", `{"dates":["2030-03-13"]}`)

	want := []string{"breakfast=date", "main=elder", "other=banana"}
	if got := f.planned(t, "2030-03-13"); !slices.Equal(got, want) {
		t.Errorf("filled %v", got)
	}
}

func TestFillPutsADishTwiceOnADayOnlyWhenNothingElseSuits(t *testing.T) {
	t.Parallel()
	f := newFixture(t)
	f.addDish(t, "apple", "")
	f.addDish(t, "banana", "")
	f.addDish(t, "cherry", "")
	// Both are planned for later days, which makes them the more recently used all day.
	f.mustDo(t, alex, "meal.put", `{"date":"2030-03-20","slot":"main","dish":"banana"}`)
	f.mustDo(t, alex, "meal.put", `{"date":"2030-03-21","slot":"main","dish":"cherry"}`)
	if _, err := f.db.Exec("UPDATE dish SET suits = '[]'"); err != nil {
		t.Fatal(err)
	}
	f.mustDo(t, alex, "plan.fill", `{"dates":["2030-03-13"]}`)
	if got, want := f.planned(t, "2030-03-13"), []string{"breakfast=apple", "main=banana", "other=cherry"}; !slices.Equal(got, want) {
		t.Errorf("filled %v", got)
	}

	f.mustDo(t, alex, "dish.remove", `{"id":"cherry"}`)
	f.mustDo(t, alex, "plan.fill", `{"dates":["2030-03-14"]}`)
	if got, want := f.planned(t, "2030-03-14"), []string{"breakfast=apple", "main=banana", "other=apple"}; !slices.Equal(got, want) {
		t.Errorf("with two dishes, filled %v", got)
	}
}

func TestFillWithNoDishItCanUseSaysSo(t *testing.T) {
	t.Parallel()
	f := newFixture(t)
	if _, err := f.do(alex, "plan.fill", `{"dates":["2030-03-14"]}`); code(err) != NoDishes {
		t.Errorf("no dishes: %v", err)
	}
	f.addDish(t, "porridge", `,"suits":["breakfast"]`)
	f.mustDo(t, alex, "plan.fill", `{"dates":["2030-03-14"]}`)
	if got := f.planned(t, "2030-03-14"); !slices.Equal(got, []string{"breakfast=porridge"}) {
		t.Errorf("filled %v", got)
	}
	// Nothing to fill is no refusal.
	f.mustDo(t, alex, "dish.remove", `{"id":"porridge"}`)
	f.mustDo(t, alex, "plan.fill", `{"dates":["2030-03-14"]}`)
	for _, args := range []string{`{"dates":["2030-03-28"]}`, `{"dates":["soon"]}`} {
		if _, err := f.do(alex, "plan.fill", args); code(err) != Invalid {
			t.Errorf("%s: %v", args, err)
		}
	}
}

func TestFillLeavesPastDaysAlone(t *testing.T) {
	t.Parallel()
	f := newFixture(t)
	f.addDish(t, "a", "")
	if _, err := f.do(alex, "plan.fill", `{"dates":["2030-03-12","2030-03-14"]}`); code(err) != Invalid {
		t.Errorf("a day that has passed: %v", err)
	}
	if got := f.planned(t, "2030-03-14"); len(got) != 0 {
		t.Errorf("planned %v", got)
	}
	f.mustDo(t, alex, "plan.fill", `{"dates":["2030-03-13"]}`)
}
