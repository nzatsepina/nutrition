package planner

import (
	"context"
	"encoding/json"
	"errors"
	"reflect"
	"slices"
	"strconv"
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

func TestVitaminsFromClaudeAreAnEstimateToo(t *testing.T) {
	t.Parallel()
	f := newFixture(t)
	made := f.mustDo(t, alex, "claude.dish.create", `{"name":"a","vitamins":{"iron":2}}`).After.(*Dish)
	if !made.Estimated {
		t.Error("made with vitamins alone, not marked")
	}
	f.addDish(t, "typed", `,"kcal":300`)
	f.addDish(t, "bare", "")
	for _, step := range []struct {
		id, args  string
		estimated bool
	}{
		{"typed", `"vitamins":{}`, false},
		{"bare", `"vitamins":{"iron":2}`, true},
		{"bare", `"vitamins":{}`, false},
		{"typed", `"vitamins":{"iron":2}`, true},
		// Taking them out again leaves what was marked.
		{"typed", `"vitamins":{}`, true},
	} {
		f.mustDo(t, alex, "claude.dish.update", `{"id":"`+step.id+`",`+step.args+`}`)
		if got := f.dishSeen(t, step.id).Estimated; got != step.estimated {
			t.Errorf("%s %s: estimated %v", step.id, step.args, got)
		}
	}
}

func TestTheEstimatedMarkFollowsWhatIsLeftFromClaude(t *testing.T) {
	t.Parallel()
	f := newFixture(t)
	f.mustDo(t, alex, "claude.dish.create", `{"id":"stew","name":"Stew","kcal":400,"vitamins":{"iron":2}}`)
	f.addDish(t, "typed", `,"kcal":300,"fat":9`)
	for _, step := range []struct {
		typ, id, args string
		estimated     bool
	}{
		// Claude's vitamins stay, whatever a person does to the figures.
		{"dish.update", "stew", `"kcal":410`, true},
		{"dish.update", "stew", `"kcal":null`, true},
		{"dish.update", "stew", `"vitamins":{}`, false},
		// Taking a figure out gives none.
		{"claude.dish.update", "typed", `"fat":null`, false},
		{"dish.update", "typed", `"vitamins":{"iron":1}`, false},
		{"dish.update", "typed", `"kcal":310`, false},
	} {
		f.mustDo(t, alex, step.typ, `{"id":"`+step.id+`",`+step.args+`}`)
		if got := f.dishSeen(t, step.id).Estimated; got != step.estimated {
			t.Errorf("%s %s %s: estimated %v", step.typ, step.id, step.args, got)
		}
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

func TestDishFromClaudeIsNewToYouUntilADayBeforeTodayHasUsedIt(t *testing.T) {
	t.Parallel()
	f := newFixture(t)
	made := func(name string) string {
		return f.mustDo(t, alex, "claude.dish.create", `{"name":"`+name+`"}`).After.(*Dish).ID
	}
	today, past := made("today"), made("past")
	f.mustDo(t, alex, "dish.update", `{"id":"`+today+`","name":"Today's"}`)
	f.mustDo(t, alex, "meal.put", `{"date":"2030-03-13","slot":"main","dish":"`+today+`"}`)
	f.mustDo(t, alex, "meal.put", `{"date":"2030-03-12","slot":"main","dish":"`+past+`"}`)

	if !f.dishSeen(t, today).NewToYou || f.dishSeen(t, past).NewToYou {
		t.Error("today's is new, yesterday's is not")
	}
}

func TestDishAddedOnThePageIsNeverNewToYou(t *testing.T) {
	t.Parallel()
	f := newFixture(t)
	r := f.mustDo(t, alex, "dish.create", `{"id":"soup","name":"Soup"}`)
	f.mustDo(t, alex, "claude.dish.update", `{"id":"soup","kcal":300}`)

	if r.After.(*Dish).NewToYou || f.dishSeen(t, "soup").NewToYou {
		t.Error("whoever added it knows it")
	}
}

func TestDishReadsFindTheirMealsByDish(t *testing.T) {
	t.Parallel()
	f := newFixture(t)
	// A plan that does not look meals up by dish reads more of them the longer the household plans.
	for query, args := range map[string][]any{selectDishes: {"2030-03-13"}, selectLastUses: nil} {
		rows, err := f.db.Query("EXPLAIN QUERY PLAN "+query, args...)
		if err != nil {
			t.Fatal(err)
		}
		var plan []string
		for rows.Next() {
			var id, parent, unused int
			var step string
			if err := rows.Scan(&id, &parent, &unused, &step); err != nil {
				t.Fatal(err)
			}
			plan = append(plan, step)
		}
		if err := errors.Join(rows.Err(), rows.Close()); err != nil {
			t.Fatal(err)
		}
		if got := strings.Join(plan, "; "); !strings.Contains(got, "meal_dish (dish_id=?") || strings.Contains(got, "SCAN meal") {
			t.Errorf("%.40s: %s", query, got)
		}
	}
}

func TestDishArgumentsTheRulesCannotTakeAreRefused(t *testing.T) {
	t.Parallel()
	f := newFixture(t)
	f.addDish(t, "soup", "")
	long := strings.Repeat("x", 3000)
	many := `[` + strings.Repeat(`"a",`, 100) + `"a"]`
	manyIngredients := `[` + strings.Repeat(`{"name":"b"},`, 100) + `{"name":"b"}]`
	var manyVitamins []string
	for i := range 61 {
		manyVitamins = append(manyVitamins, `"v`+strconv.Itoa(i)+`":1`)
	}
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
		`{"name":"a","ingredients":` + manyIngredients + `}`:    Invalid,
		`{"name":"a","ingredients":[{"name":"` + strings.Repeat("x", 121) + `"}]}`:             Invalid,
		`{"name":"a","ingredients":[{"name":"b","amount":"` + strings.Repeat("1", 61) + `"}]}`: Invalid,
		`{"name":"a","vitamins":{` + strings.Join(manyVitamins, ",") + `}}`:                    Invalid,
		`{"name":"a","vitamins":{"` + strings.Repeat("v", 41) + `":1}}`:                        Invalid,
		`{"name":"a","estimated":true}`:                                                        Invalid,
		`{"name":"a","id":"a/b"}`:                                                              Invalid,
		`{"name":"a","id":"soup"}`:                                                             Invalid,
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

func TestTasteCanBeFineAndAMarkCanBeChanged(t *testing.T) {
	t.Parallel()
	f := newFixture(t)
	f.addDish(t, "soup", "")
	for _, mark := range []string{MarkFine, MarkLove, MarkNever, MarkFine} {
		f.mustDo(t, alex, "taste.set", `{"dish":"soup","mark":"`+mark+`"}`)
		if got := f.see(t, context.Background(), alex).Taste; !slices.Equal(got, []Taste{{Dish: "soup", Mark: mark}}) {
			t.Errorf("after marking it %s: %+v", mark, got)
		}
	}
}

// openedDish is a dish as the snapshot hands it to a form.
func openedDish(t *testing.T, f *fixture, id string) map[string]any {
	t.Helper()
	b, err := json.Marshal(f.dishSeen(t, id))
	if err != nil {
		t.Fatal(err)
	}
	var fields map[string]any
	if err := json.Unmarshal(b, &fields); err != nil {
		t.Fatal(err)
	}
	for _, never := range []string{"id", "estimated", "removed", "newToYou"} {
		delete(fields, never)
	}
	return fields
}

// dishUpdate sends the changed fields, with what the form opened on for each.
func dishUpdate(t *testing.T, id string, opened, changed map[string]any) string {
	t.Helper()
	was := map[string]any{}
	args := map[string]any{"id": id, "was": was}
	for field, v := range changed {
		args[field], was[field] = v, opened[field]
	}
	b, err := json.Marshal(args)
	if err != nil {
		t.Fatal(err)
	}
	return string(b)
}

const soup = `,"oneLine":"warm","serves":4,"cookMin":30,"kcal":300.5,"protein":0,"suits":["other","main"],
	"vitamins":{"iron":2,"b12":0.1},"ingredients":[{"name":"leek","amount":"2"},{"name":"salt","amount":""}],
	"steps":["chop","boil"]`

func TestDishEditOverANewerChangeOfTheSameFieldIsRefusedAndWritesNothing(t *testing.T) {
	t.Parallel()
	for name, c := range map[string]struct {
		field        string
		theirs, mine any
	}{
		"an ingredient's amount": {"ingredients", []Ingredient{{"leek", "3"}, {"salt", ""}}, []Ingredient{{"leek", "4"}}},
		"ingredients reordered":  {"ingredients", []Ingredient{{"salt", ""}, {"leek", "2"}}, []Ingredient{{"leek", "4"}}},
		"a step":                 {"steps", []string{"chop", "simmer"}, []string{"chop", "fry"}},
		"a figure":               {"kcal", 310, 320},
		"a figure cleared":       {"serves", nil, 2},
		"a vitamin":              {"vitamins", map[string]float64{"iron": 3}, map[string]float64{}},
		"the slots":              {"suits", []string{"main"}, []string{"breakfast"}},
	} {
		t.Run(name, func(t *testing.T) {
			t.Parallel()
			f := newFixture(t)
			f.addDish(t, "soup", soup)
			opened := openedDish(t, f, "soup")
			f.mustDo(t, alex, "dish.update", dishUpdate(t, "soup", opened, map[string]any{c.field: c.theirs}))
			saved := openedDish(t, f, "soup")

			_, err := f.do(alex, "dish.update",
				dishUpdate(t, "soup", opened, map[string]any{c.field: c.mine, "name": "Mine"}))

			if code(err) != Changed {
				t.Errorf("%v", err)
			}
			if now := openedDish(t, f, "soup"); !reflect.DeepEqual(now, saved) {
				t.Errorf("written: %v", now)
			}
		})
	}
}

func TestDishEditOfAnotherFieldKeepsTheNewerChange(t *testing.T) {
	t.Parallel()
	f := newFixture(t)
	f.addDish(t, "soup", soup)
	opened := openedDish(t, f, "soup")
	f.mustDo(t, alex, "dish.update", `{"id":"soup","steps":["stir"]}`)

	f.mustDo(t, alex, "dish.update", dishUpdate(t, "soup", opened, map[string]any{"name": "Leek soup"}))

	if d := f.dishSeen(t, "soup"); d.Name != "Leek soup" || !slices.Equal(d.Steps, []string{"stir"}) {
		t.Errorf("%+v", d)
	}
}

func TestDishFormOpenedOnTheSnapshotAndSavedUntouchedIsTaken(t *testing.T) {
	t.Parallel()
	f := newFixture(t)
	f.addDish(t, "soup", soup)
	f.addDish(t, "bare", "")
	for _, id := range []string{"soup", "bare"} {
		opened := openedDish(t, f, id)
		f.mustDo(t, alex, "dish.update", dishUpdate(t, id, opened, opened))
	}
	// Values that tidy to what is saved are the same values.
	f.mustDo(t, alex, "dish.update", `{"id":"soup","name":"Leek soup","oneLine":"hot","suits":["main"],
		"was":{"name":" soup ","oneLine":"warm ","suits":["other","main","main"]}}`)
}

func TestDishWasMayOnlyNameWhatIsSent(t *testing.T) {
	t.Parallel()
	f := newFixture(t)
	f.addDish(t, "soup", "")
	for name, c := range map[string]struct{ typ, args string }{
		"a field not sent": {"dish.update", `{"id":"soup","name":"a","was":{"oneLine":""}}`},
		"an unknown field": {"dish.update", `{"id":"soup","name":"a","was":{"colour":1}}`},
		"the id":           {"dish.update", `{"id":"soup","name":"a","was":{"id":"soup"}}`},
		"on a new dish":    {"dish.create", `{"name":"a","was":{"name":"a"}}`},
	} {
		if _, err := f.do(alex, c.typ, c.args); code(err) != Invalid {
			t.Errorf("%s: %v", name, err)
		}
	}
}
