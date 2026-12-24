package planner

import (
	"context"
	"encoding/json"
	"errors"
	"maps"
	"reflect"
	"slices"
	"testing"
	"time"
)

// Wednesday, the fixture's day.
const eatenToday = "2030-03-13"

// eaters is a household with two people and a planned breakfast of porridge today.
func eaters(t *testing.T) *fixture {
	t.Helper()
	f, _, _ := pair(t)
	f.addDish(t, "porridge", `,"kcal":330,"protein":16,"vitamins":{"iron":3}`)
	f.addDish(t, "soup", `,"kcal":200`)
	f.must(t, alex, "meal.put", `{"date":"`+eatenToday+`","slot":"breakfast","dish":"porridge","was":null}`)
	return f
}

// breakfast is the arguments of a put of today's porridge as planned, with some of them changed.
func breakfast(mark string, was any, change map[string]any) string {
	return record(map[string]any{
		"id": eatenToday + ":breakfast", "date": eatenToday, "slot": "breakfast", "mark": mark, "state": "eaten",
		"dish": "porridge", "name": "porridge", "portion": 1,
		"food":    map[string]any{"kcal": 330, "protein": 16, "vitamins": map[string]any{"iron": 3}},
		"planned": map[string]any{"dish": "porridge", "name": "porridge", "kcal": 330},
		"was":     was,
	}, change)
}

// typed is the arguments of a new extra typed in, with some of them changed.
func typed(change map[string]any) string {
	return record(map[string]any{
		"id": "x-cake", "date": eatenToday, "slot": nil, "mark": "c1", "state": "eaten",
		"dish": nil, "name": "Lemon cake", "portion": 1, "food": map[string]any{"kcal": 600},
		"planned": nil, "was": nil,
	}, change)
}

func record(args, change map[string]any) string {
	maps.Copy(args, change)
	b, err := json.Marshal(args)
	if err != nil {
		panic(err)
	}
	return string(b)
}

func (f *fixture) eaten(t *testing.T, email string) []Eaten {
	t.Helper()
	return f.see(t, context.Background(), email).Eaten
}

func marks(all []Eaten) (got []string) {
	for _, e := range all {
		got = append(got, e.ID+"="+e.Mark)
	}
	return got
}

func TestEatenIsSeenAndChangedByItsOwnPersonOnly(t *testing.T) {
	t.Parallel()
	f := eaters(t)
	f.must(t, alex, "eaten.put", breakfast("a1", nil, nil))
	f.must(t, alex, "eaten.put", typed(nil))

	if got := f.eaten(t, sam); got == nil || len(got) != 0 {
		t.Errorf("sam sees %+v", got)
	}
	// Alex's mark is no help to sam, and a refusal carries nothing.
	_, err := f.do(sam, "eaten.put", breakfast("s1", "a1", map[string]any{"portion": 2}))
	var refusal *Refusal
	if !errors.As(err, &refusal) || refusal.Code != Changed || refusal.With != nil {
		t.Errorf("sam naming alex's mark: %v %+v", err, refusal)
	}
	gone := f.must(t, sam, "eaten.remove", `{"id":"x-cake","date":"`+eatenToday+`","was":"c1"}`)
	if gone.Changed || gone.Before != (*Eaten)(nil) {
		t.Errorf("sam removing alex's extra: %+v", gone)
	}
	put := f.must(t, sam, "eaten.put", breakfast("s2", nil, map[string]any{"portion": 2}))
	f.must(t, sam, "eaten.put", typed(map[string]any{"mark": "s3", "name": "Plum"}))
	if put.Before != (*Eaten)(nil) {
		t.Errorf("sam's put found %+v", put.Before)
	}

	want := []string{eatenToday + ":breakfast=a1", "x-cake=c1"}
	if got := marks(f.eaten(t, alex)); !slices.Equal(got, want) {
		t.Errorf("alex has %v", got)
	}
	want = []string{eatenToday + ":breakfast=s2", "x-cake=s3"}
	if got := marks(f.eaten(t, sam)); !slices.Equal(got, want) {
		t.Errorf("sam has %v", got)
	}
	// Under the same id, a remove reaches the remover's own.
	f.must(t, sam, "eaten.remove", `{"id":"x-cake","date":"`+eatenToday+`","was":"s3"}`)
	if got := marks(f.eaten(t, alex)); len(got) != 2 {
		t.Errorf("after sam's remove alex has %v", got)
	}
}

func TestEatenKeepsItsFoodWhenTheDishAndThePlanChange(t *testing.T) {
	t.Parallel()
	f := eaters(t)
	f.must(t, alex, "eaten.put", breakfast("a1", nil, nil))
	before := f.eaten(t, alex)

	f.must(t, alex, "dish.update", `{"id":"porridge","name":"Gruel","kcal":999}`)
	f.must(t, alex, "meal.put", `{"date":"`+eatenToday+`","slot":"breakfast","dish":"soup","was":"porridge"}`)
	f.must(t, alex, "dish.remove", `{"id":"porridge"}`)

	if got := f.eaten(t, alex); !reflect.DeepEqual(got, before) {
		t.Errorf("got %+v, want %+v", got, before)
	}
	f.must(t, alex, "eaten.put", breakfast("a2", "a1", map[string]any{"portion": 2}))
}

func TestEatenPutAndRemoveOnlyWhatTheSenderSaw(t *testing.T) {
	t.Parallel()
	f := eaters(t)
	id := eatenToday + ":breakfast"
	f.must(t, alex, "eaten.put", breakfast("a1", nil, nil))
	half := map[string]any{"portion": 0.5}
	remove := func(was string) string { return `{"id":"` + id + `","date":"` + eatenToday + `","was":` + was + `}` }

	for typ, args := range map[string]string{
		"eaten.put":    breakfast("b1", nil, half),
		"eaten.remove": remove(`"stale"`),
	} {
		if _, err := f.do(alex, typ, args); code(err) != Changed {
			t.Errorf("%s of what was not seen: %v", typ, err)
		}
	}
	if _, err := f.do(alex, "eaten.remove", remove("null")); code(err) != Changed {
		t.Errorf("a remove that saw nothing: %v", err)
	}

	// The same content again is taken, and its mark is the one the next command names.
	same := f.must(t, alex, "eaten.put", breakfast("a2", nil, nil))
	if got := marks(f.eaten(t, alex)); !same.Changed || !slices.Equal(got, []string{id + "=a2"}) {
		t.Errorf("same content: changed %v, %v", same.Changed, got)
	}
	if again := f.must(t, alex, "eaten.put", breakfast("a2", nil, nil)); again.Changed {
		t.Error("the same record and mark changed something")
	}
	f.must(t, alex, "eaten.put", breakfast("a3", "a2", half))
	f.must(t, alex, "eaten.put", breakfast("a4", "a3", nil))
	f.must(t, alex, "eaten.remove", remove(`"a4"`))
	if gone := f.must(t, alex, "eaten.remove", remove(`"a4"`)); gone.Changed {
		t.Error("removing what is gone changed something")
	}
	if got := f.eaten(t, alex); len(got) != 0 {
		t.Errorf("left %+v", got)
	}
}

func TestEatenCommandSentAgainChangesNothing(t *testing.T) {
	t.Parallel()
	f := eaters(t)
	send := Command{ID: "once", Type: "eaten.put", Args: json.RawMessage(breakfast("a1", nil, nil))}
	if _, err := f.Do(context.Background(), alex, send); err != nil {
		t.Fatal(err)
	}
	f.must(t, alex, "eaten.remove", `{"id":"`+eatenToday+`:breakfast","date":"`+eatenToday+`","was":"a1"}`)
	r, err := f.Do(context.Background(), alex, send)
	if err != nil || r.Changed || len(f.eaten(t, alex)) != 0 {
		t.Errorf("%v %+v", err, r)
	}
}

func TestEatenTakesDatesOfTheLastFortnightAndToday(t *testing.T) {
	t.Parallel()
	f := eaters(t)
	for date, want := range map[string]Code{
		"2030-02-26": Invalid, "2030-02-27": "", eatenToday: "", "2030-03-14": Invalid, "2030-3-1": Invalid,
	} {
		put := typed(map[string]any{"id": "x" + date, "date": date})
		if _, err := f.do(alex, "eaten.put", put); code(err) != want {
			t.Errorf("put on %s: %v", date, err)
		}
		if _, err := f.do(alex, "eaten.remove", `{"id":"x-none","date":"`+date+`","was":null}`); code(err) != want {
			t.Errorf("remove on %s: %v", date, err)
		}
	}
	// A record that has left the window is out of reach, whatever date is claimed for it.
	f.clock = f.clock.Add(24 * time.Hour)
	for typ, args := range map[string]string{
		"eaten.remove": `{"id":"x2030-02-27","date":"` + eatenToday + `","was":"c1"}`,
		"eaten.put":    typed(map[string]any{"id": "x2030-02-27", "date": eatenToday, "was": "c1", "mark": "c2"}),
	} {
		if _, err := f.do(alex, typ, args); code(err) != Invalid {
			t.Errorf("%s of an old record: %v", typ, err)
		}
	}
	if got := marks(f.eaten(t, alex)); !slices.Equal(got, []string{"x2030-03-13=c1"}) {
		t.Errorf("sent %v", got)
	}
	if n := f.text(t, "SELECT count(*) FROM eaten"); n != "2" {
		t.Errorf("kept %s", n)
	}
}

func TestEatenRefusesWhatTheRulesCannotKeep(t *testing.T) {
	t.Parallel()
	f := eaters(t)
	food := func(more map[string]any) map[string]any { return map[string]any{"food": more} }
	many := map[string]any{}
	for i := range mostVitamins + 1 {
		many[string(rune('A'+i))] = 1
	}
	long := string(make([]byte, longestDishName+1))
	cases := map[string]string{
		"a portion of three":   breakfast("a", nil, map[string]any{"portion": 3}),
		"no mark":              breakfast("", nil, nil),
		"an id not its meal's": breakfast("a", nil, map[string]any{"id": "x-1"}),
		"another slot":         breakfast("a", nil, map[string]any{"slot": "supper"}),
		"another state":        breakfast("a", nil, map[string]any{"state": "binned"}),
		"eaten without food":   breakfast("a", nil, map[string]any{"food": nil}),
		"eaten without a name": breakfast("a", nil, map[string]any{"name": "  "}),
		"a long name":          breakfast("a", nil, map[string]any{"name": long}),
		"skipped with food":    breakfast("a", nil, map[string]any{"state": "skipped"}),
		"a negative figure":    breakfast("a", nil, food(map[string]any{"fat": -1})),
		"a huge figure":        breakfast("a", nil, food(map[string]any{"carb": mostFigure + 1})),
		"a negative vitamin":   breakfast("a", nil, food(map[string]any{"vitamins": map[string]any{"iron": -1}})),
		"a nameless vitamin":   breakfast("a", nil, food(map[string]any{"vitamins": map[string]any{"": 1}})),
		"too many vitamins":    breakfast("a", nil, food(map[string]any{"vitamins": many})),
		"an unknown figure":    breakfast("a", nil, food(map[string]any{"salt": 1})),
		"negative planned": breakfast("a", nil,
			map[string]any{"planned": map[string]any{"dish": "soup", "name": "soup", "kcal": -1}}),
		"an extra id like a meal's": typed(map[string]any{"id": eatenToday + ":main"}),
		"a skipped extra":           typed(map[string]any{"state": "skipped", "food": nil}),
		"an extra that was planned": typed(map[string]any{"planned": map[string]any{"dish": "soup", "name": "soup"}}),
		"a typed size of 500":       typed(food(map[string]any{"kcal": 500})),
		"typed with protein":        typed(food(map[string]any{"kcal": 300, "protein": 1})),
		"typed with a vitamin":      typed(food(map[string]any{"kcal": 300, "vitamins": map[string]any{"iron": 1}})),
		"two typed portions":        typed(map[string]any{"portion": 2}),
	}
	for name, args := range cases {
		if _, err := f.do(alex, "eaten.put", args); code(err) != Invalid {
			t.Errorf("%s: %v", name, err)
		}
	}
	for name, change := range map[string]map[string]any{
		"an unknown dish":         {"dish": "nothing"},
		"an unknown planned dish": {"planned": map[string]any{"dish": "nothing", "name": "x"}},
	} {
		if _, err := f.do(alex, "eaten.put", breakfast("a", nil, change)); code(err) != NotFound {
			t.Errorf("%s: %v", name, err)
		}
	}
	if got := f.eaten(t, alex); len(got) != 0 {
		t.Errorf("kept %+v", got)
	}
}

func TestEatenRecordingLeavesThePlanKitchenAndShoppingAlone(t *testing.T) {
	t.Parallel()
	f := eaters(t)
	f.must(t, alex, "dish.update", `{"id":"soup","serves":2,"ingredients":[{"name":"Leek","amount":"2"}]}`)
	f.must(t, alex, "meal.put", `{"date":"`+eatenToday+`","slot":"main","dish":"soup","was":null}`)
	f.must(t, alex, "kitchen.create", `{"name":"Leek","place":"fridge","kind":"count","amount":5,"unit":""}`)
	before := f.see(t, context.Background(), alex)

	f.must(t, alex, "eaten.put", breakfast("a1", nil, map[string]any{"state": "skipped", "food": nil, "dish": nil, "name": ""}))
	f.must(t, alex, "eaten.put", typed(map[string]any{"dish": "soup", "portion": 2}))

	after := f.see(t, context.Background(), alex)
	if len(after.Eaten) != 2 || after.Revision == before.Revision {
		t.Fatalf("recorded %+v", after.Eaten)
	}
	after.Eaten, after.Revision = before.Eaten, before.Revision
	if !reflect.DeepEqual(after, before) {
		t.Errorf("got %+v, want %+v", after, before)
	}
}

func TestEatenForACallerWithNoPageTakesTheDishAndPlanAsTheyAre(t *testing.T) {
	t.Parallel()
	f := eaters(t)
	id := eatenToday + ":breakfast"
	put := func(mark, was, more string) {
		t.Helper()
		f.must(t, alex, "claude.eaten.put", `{"id":"`+id+`","date":"`+eatenToday+`","slot":"breakfast","mark":"`+
			mark+`","was":`+was+`,`+more+`}`)
	}
	put("a1", "null", `"state":"eaten","dish":"porridge"`)
	// Exactly what a page would have sent, so a page's resend of it is no conflict.
	if same := f.must(t, alex, "eaten.put", breakfast("a1", nil, nil)); same.Changed {
		t.Errorf("differs from the page's: %+v", same.Before)
	}

	// What was recorded stays, though the dish and the plan have moved on.
	f.must(t, alex, "dish.update", `{"id":"porridge","kcal":999}`)
	f.must(t, alex, "meal.put", `{"date":"`+eatenToday+`","slot":"breakfast","dish":"soup","was":"porridge"}`)
	put("a2", `"a1"`, `"state":"eaten","dish":"porridge","portion":2`)
	got := f.eaten(t, alex)[0]
	if *got.Food.Kcal != 330 || got.Portion != 2 || got.Planned.Dish != "porridge" || *got.Planned.Kcal != 330 {
		t.Errorf("a new portion: %+v %+v %+v", got, *got.Food, *got.Planned)
	}
	put("a3", `"a2"`, `"state":"eaten","name":"Toast","kcal":300`)
	put("a4", `"a3"`, `"state":"skipped"`)
	got = f.eaten(t, alex)[0]
	if got.State != StateSkipped || got.Food != nil || *got.Dish != "porridge" || got.Name != "porridge" {
		t.Errorf("skipped: %+v", got)
	}
	// Eaten as planned after all: measured against the figures just taken, so no difference.
	put("a5", `"a4"`, `"state":"eaten","dish":"porridge"`)
	got = f.eaten(t, alex)[0]
	if *got.Food.Kcal != 999 || *got.Planned.Kcal != 999 {
		t.Errorf("as planned again: %v planned %v", *got.Food.Kcal, *got.Planned.Kcal)
	}

	// A removed dish can still be named, and an empty slot had nothing planned.
	f.must(t, alex, "dish.remove", `{"id":"porridge"}`)
	f.must(t, alex, "claude.eaten.put", `{"id":"`+eatenToday+`:main","date":"`+eatenToday+
		`","slot":"main","mark":"m1","was":null,"state":"eaten","dish":"porridge"}`)
	if got = f.eaten(t, alex)[1]; got.Planned != nil || *got.Food.Kcal != 999 {
		t.Errorf("an empty slot: %+v", got)
	}
	if _, err := f.do(alex, "claude.eaten.put", `{"id":"x-1","date":"`+eatenToday+
		`","mark":"x1","state":"eaten","dish":"soup","kcal":300}`); code(err) != Invalid {
		t.Errorf("a dish and a size: %v", err)
	}
}

func TestEatenSaidAgainByACallerWithNoPageKeepsItsMark(t *testing.T) {
	t.Parallel()
	f := eaters(t)
	say := func(mark string, was any) Result {
		return f.must(t, alex, "claude.eaten.put", record(map[string]any{
			"id": "x-cake", "date": eatenToday, "mark": mark, "state": "eaten", "name": " Lemon  cake", "kcal": 600, "was": was,
		}, nil))
	}
	say("c1", nil)
	again := say("c2", "c1")
	if got := marks(f.eaten(t, alex)); again.Changed || !slices.Equal(got, []string{"x-cake=c1"}) {
		t.Errorf("changed %v, records %v", again.Changed, got)
	}
	// A screen still holding the record from before can send its change.
	f.must(t, alex, "eaten.put", typed(map[string]any{"mark": "p1", "name": "Plum cake", "was": "c1"}))
}

func TestEatenAsPlannedAfterTheDishWasRemovedKeepsWhatWasPlanned(t *testing.T) {
	t.Parallel()
	f := eaters(t)
	f.must(t, alex, "eaten.put", breakfast("a1", nil, map[string]any{"state": "skipped", "food": nil}))
	f.must(t, alex, "dish.update", `{"id":"porridge","name":"gruel","kcal":999}`)
	f.must(t, alex, "dish.remove", `{"id":"porridge"}`)
	f.must(t, alex, "claude.eaten.put", `{"id":"`+eatenToday+`:breakfast","date":"`+eatenToday+
		`","slot":"breakfast","mark":"a2","was":"a1","state":"eaten","dish":"porridge"}`)
	got := f.eaten(t, alex)[0]
	if got.Name != "porridge" || *got.Food.Kcal != 330 || got.Food.Protein != nil || *got.Planned.Kcal != 330 {
		t.Errorf("%+v %+v %+v", got, *got.Food, *got.Planned)
	}
}

func TestARemovedDishIsSentToThePersonWhoseRecordNamesIt(t *testing.T) {
	t.Parallel()
	f := eaters(t)
	// Soup is alex's extra, and porridge only what alex had planned before eating something else.
	f.must(t, alex, "eaten.put", typed(map[string]any{"dish": "soup", "name": "soup", "food": map[string]any{"kcal": 200}}))
	f.must(t, alex, "eaten.put", breakfast("a1", nil, map[string]any{"dish": nil, "food": map[string]any{"kcal": 600}}))
	f.must(t, alex, "meal.put", `{"date":"`+eatenToday+`","slot":"breakfast","dish":null,"was":"porridge"}`)
	f.must(t, alex, "dish.remove", `{"id":"porridge"}`)
	f.must(t, alex, "dish.remove", `{"id":"soup"}`)

	sent := func(email string) (ids []string) {
		for _, d := range f.see(t, context.Background(), email).Dishes {
			ids = append(ids, d.ID)
		}
		return ids
	}
	if got := sent(alex); !slices.Equal(got, []string{"porridge", "soup"}) {
		t.Errorf("alex is sent %v", got)
	}
	if got := sent(sam); len(got) != 0 {
		t.Errorf("sam is sent %v", got)
	}
}

func TestExtrasComeInTheOrderTheyWereMade(t *testing.T) {
	t.Parallel()
	f := eaters(t)
	for _, id := range []string{"x-c", "x-b", "x-a"} {
		f.must(t, alex, "eaten.put", typed(map[string]any{"id": id}))
	}
	// Changing one does not make it anew.
	f.must(t, alex, "eaten.put", typed(map[string]any{"id": "x-c", "name": "Plum", "mark": "c2", "was": "c1"}))
	if got := marks(f.eaten(t, alex)); !slices.Equal(got, []string{"x-c=c2", "x-b=c1", "x-a=c1"}) {
		t.Errorf("%v", got)
	}
}
