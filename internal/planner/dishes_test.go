package planner

import (
	"context"
	"errors"
	"slices"
	"strings"
	"testing"
)

const robin = "robin@example.com"

func (f *fixture) mustDo(t *testing.T, email, typ, args string) Result {
	t.Helper()
	r, err := f.do(email, typ, args)
	if err != nil {
		t.Fatalf("%s %s: %v", typ, args, err)
	}
	return r
}

// addDish makes a dish as the page does, under an id the caller chooses.
func (f *fixture) addDish(t *testing.T, id, more string) {
	t.Helper()
	f.mustDo(t, alex, "dish.create", `{"id":"`+id+`","name":"`+id+`"`+more+`}`)
}

func (f *fixture) dishSeen(t *testing.T, id string) *Dish {
	t.Helper()
	for _, d := range f.see(t, context.Background(), alex).Dishes {
		if d.ID == id {
			return &d
		}
	}
	return nil
}

func TestDishWithOnlyANameKeepsItsFiguresUnknown(t *testing.T) {
	t.Parallel()
	f := newFixture(t)
	made, ok := f.mustDo(t, alex, "dish.create", `{"name":"  Green   soup "}`).After.(*Dish)
	if !ok || made.ID == "" {
		t.Fatalf("after: %+v", made)
	}
	d := f.dishSeen(t, made.ID)

	if d.Name != "Green soup" || d.Estimated || d.Removed {
		t.Errorf("%+v", d)
	}
	if d.Serves != nil || d.CookMin != nil || d.Kcal != nil || d.Protein != nil || d.Fibre != nil || d.Fat != nil || d.Carb != nil {
		t.Errorf("a figure nobody gave: %+v", d)
	}
	if d.Vitamins == nil || d.Ingredients == nil || d.Steps == nil || d.Suits == nil {
		t.Errorf("a null list: %+v", d)
	}
}

func TestDishUpdateKeepsWhatItDoesNotNameAndClearsWhatItNamesNull(t *testing.T) {
	t.Parallel()
	f := newFixture(t)
	f.addDish(t, "soup", `,"oneLine":"warm","serves":4,"kcal":300,"protein":0,"suits":["other","main","main"],
		"vitamins":{"iron":2},"ingredients":[{"name":"leek","amount":"2"}],"steps":["boil"," "]`)
	r := f.mustDo(t, alex, "dish.update", `{"id":"soup","name":"Leek soup","kcal":null}`)
	d := f.dishSeen(t, "soup")

	if d.Name != "Leek soup" || d.Kcal != nil || d.Protein == nil || *d.Protein != 0 {
		t.Errorf("figures: %+v", d)
	}
	if d.OneLine != "warm" || *d.Serves != 4 || d.Vitamins["iron"] != 2 || len(d.Ingredients) != 1 ||
		!slices.Equal(d.Steps, []string{"boil"}) || !slices.Equal(d.Suits, []string{SlotMain, SlotOther}) {
		t.Errorf("lost: %+v", d)
	}
	before, after := r.Before.(*Dish), r.After.(*Dish)
	if before.Name != "soup" || after.Name != "Leek soup" {
		t.Errorf("before %q, after %q", before.Name, after.Name)
	}
}

func TestDishIsEstimatedOnlyUntilAPersonChangesAFigure(t *testing.T) {
	t.Parallel()
	f := newFixture(t)
	made := f.mustDo(t, alex, "claude.dish.create", `{"name":"Stew","kcal":400}`).After.(*Dish)
	id := `{"id":"` + made.ID + `",`
	for _, step := range []struct {
		typ, args string
		estimated bool
	}{
		{"dish.update", id + `"name":"Bean stew","kcal":400,"steps":["stir"]}`, true},
		{"dish.update", id + `"kcal":410}`, false},
		{"claude.dish.update", id + `"name":"Stew","kcal":410}`, false},
		{"claude.dish.update", id + `"fat":9}`, true},
		{"dish.update", id + `"fat":null}`, false},
		{"claude.dish.update", id + `"carb":50}`, true},
		{"claude.dish.update", id + `"kcal":null,"carb":null}`, false},
	} {
		f.mustDo(t, alex, step.typ, step.args)
		if got := f.dishSeen(t, made.ID).Estimated; got != step.estimated {
			t.Errorf("after %s %s: estimated %v", step.typ, step.args, got)
		}
	}
	bare := f.mustDo(t, alex, "claude.dish.create", `{"name":"Toast"}`).After.(*Dish)
	if !made.Estimated || bare.Estimated {
		t.Errorf("made with figures %v, without %v", made.Estimated, bare.Estimated)
	}
}

func TestDishWithATakenNameIsRefusedForClaudeOnly(t *testing.T) {
	t.Parallel()
	f := newFixture(t)
	f.mustDo(t, alex, "dish.create", `{"id":"first","name":"Борщ"}`)
	f.mustDo(t, alex, "dish.create", `{"id":"second","name":"Борщ"}`)

	_, err := f.do(alex, "claude.dish.create", `{"name":" борщ "}`)
	var r *Refusal
	if !errors.As(err, &r) || r.Code != Exists {
		t.Fatalf("got %v", err)
	}
	if there, ok := r.With.(*Dish); !ok || there.ID != "first" {
		t.Errorf("stands in the way: %+v", r.With)
	}

	f.mustDo(t, alex, "dish.remove", `{"id":"first"}`)
	f.mustDo(t, alex, "dish.remove", `{"id":"second"}`)
	f.mustDo(t, alex, "claude.dish.create", `{"name":"Борщ"}`)
}

func TestDishRemovedIsSentOnlyWhileAShownDayHoldsIt(t *testing.T) {
	t.Parallel()
	f := newFixture(t)
	f.addDish(t, "planned", "")
	f.addDish(t, "unused", "")
	f.mustDo(t, alex, "meal.put", `{"date":"2030-03-14","slot":"main","dish":"planned"}`)
	f.mustDo(t, alex, "dish.remove", `{"id":"planned"}`)
	f.mustDo(t, alex, "dish.remove", `{"id":"unused"}`)

	if d := f.dishSeen(t, "planned"); d == nil || !d.Removed {
		t.Errorf("planned: %+v", d)
	}
	if d := f.dishSeen(t, "unused"); d != nil {
		t.Errorf("unused: %+v", d)
	}
	f.mustDo(t, alex, "dish.restore", `{"id":"unused"}`)
	if d := f.dishSeen(t, "unused"); d == nil || d.Removed {
		t.Errorf("restored: %+v", d)
	}
}

func TestDishIsNewToYouUntilADayBeforeTodayHasUsedIt(t *testing.T) {
	t.Parallel()
	f := newFixture(t)
	f.addDish(t, "today", "")
	f.addDish(t, "past", "")
	f.mustDo(t, alex, "meal.put", `{"date":"2030-03-13","slot":"main","dish":"today"}`)
	f.mustDo(t, alex, "meal.put", `{"date":"2030-03-12","slot":"main","dish":"past"}`)

	if !f.dishSeen(t, "today").NewToYou || f.dishSeen(t, "past").NewToYou {
		t.Error("today's is new, yesterday's is not")
	}
}

func TestDishArgumentsTheRulesCannotTakeAreRefused(t *testing.T) {
	t.Parallel()
	f := newFixture(t)
	f.addDish(t, "soup", "")
	long := strings.Repeat("x", 3000)
	many := `[` + strings.Repeat(`"a",`, 100) + `"a"]`
	for args, want := range map[string]Code{
		`{}`:                                                    Invalid,
		`{"name":"  "}`:                                         Invalid,
		`{"name":"` + long + `"}`:                               Invalid,
		`{"name":"a","serves":0}`:                               Invalid,
		`{"name":"a","cookMin":-1}`:                             Invalid,
		`{"name":"a","kcal":-1}`:                                Invalid,
		`{"name":"a","fat":1e12}`:                               Invalid,
		`{"name":"a","suits":["dinner"]}`:                       Invalid,
		`{"name":"a","steps":` + many + `}`:                     Invalid,
		`{"name":"a","steps":["` + long + `"]}`:                 Invalid,
		`{"name":"a","ingredients":[{"name":"","amount":"2"}]}`: Invalid,
		`{"name":"a","ingredients":[{"name":"b","grams":2}]}`:   Invalid,
		`{"name":"a","vitamins":{"iron":-2}}`:                   Invalid,
		`{"name":"a","estimated":true}`:                         Invalid,
		`{"name":"a","id":"a/b"}`:                               Invalid,
		`{"name":"a","id":"soup"}`:                              Invalid,
	} {
		if _, err := f.do(alex, "dish.create", args); code(err) != want {
			t.Errorf("%.60s: %v", args, err)
		}
	}
	for _, typ := range []string{"dish.update", "dish.remove", "dish.restore"} {
		if _, err := f.do(alex, typ, `{"id":"nothing"}`); code(err) != NotFound {
			t.Errorf("%s: %v", typ, err)
		}
	}
	if _, err := f.do(alex, "dish.update", `{"id":"soup","name":null}`); code(err) != Invalid {
		t.Errorf("name taken away: %v", err)
	}
}

func TestTasteIsSentOnlyToItsOwnerAndNeverIsToldWithoutAName(t *testing.T) {
	t.Parallel()
	f := newFixture(t)
	f.addDish(t, "liver", "")
	f.addDish(t, "soup", "")
	f.mustDo(t, sam, "taste.set", `{"dish":"liver","mark":"never"}`)
	f.mustDo(t, alex, "taste.set", `{"dish":"soup","mark":"love"}`)

	mine := f.see(t, context.Background(), alex).Taste
	if !slices.Equal(mine, []Taste{{Dish: "soup", Mark: MarkLove}}) {
		t.Errorf("alex sees %+v", mine)
	}
	never, err := f.NeverDishes(context.Background(), alex)
	if err != nil || len(never) != 1 || !never["liver"] {
		t.Errorf("never: %v, %v", never, err)
	}

	f.mustDo(t, sam, "taste.set", `{"dish":"liver","mark":null}`)
	if left := f.see(t, context.Background(), sam).Taste; len(left) != 0 {
		t.Errorf("sam still has %+v", left)
	}
}

func TestTasteOfAnUnknownMarkOrDishIsRefused(t *testing.T) {
	t.Parallel()
	f := newFixture(t)
	f.addDish(t, "soup", "")
	if _, err := f.do(alex, "taste.set", `{"dish":"soup","mark":"adore"}`); code(err) != Invalid {
		t.Errorf("mark: %v", err)
	}
	if _, err := f.do(alex, "taste.set", `{"dish":"nothing","mark":"love"}`); code(err) != NotFound {
		t.Errorf("dish: %v", err)
	}
}
