package planner

import (
	"context"
	"encoding/json"
	"reflect"
	"slices"
	"strconv"
	"strings"
	"testing"
)

func supplementArgs(id, name string, takers ...string) string {
	args := map[string]any{"name": name, "serving": "tablet", "perDay": 2, "takers": takers,
		"amounts": map[string]float64{"vitaminD": 3.75}}
	if id != "" {
		args["id"] = id
	}
	b, _ := json.Marshal(args)
	return string(b)
}

func TestSupplementIsAddedEditedRemovedAndRestoredByAnyMember(t *testing.T) {
	t.Parallel()
	f, alexID, samID := pair(t)
	all := func() []Supplement { return f.see(t, context.Background(), alex).Supplements }

	f.must(t, sam, "supplement.create", supplementArgs("", "zinc", samID))
	f.must(t, sam, "supplement.create", supplementArgs("", " Multivitamin ", samID, alexID, samID))
	got := all()
	if len(got) != 2 || got[0].Name != "Multivitamin" || got[1].Name != "zinc" {
		t.Fatalf("in name order: %+v", got)
	}
	multi := got[0]
	if !slices.Equal(multi.Takers, []string{alexID, samID}) || multi.PerDay != 2 || multi.Amounts["vitaminD"] != 3.75 {
		t.Errorf("added: %+v", multi)
	}
	if got[1].Colour != 0 || multi.Colour != 1 {
		t.Errorf("colours %d and %d", got[1].Colour, multi.Colour)
	}

	f.must(t, alex, "supplement.update", supplementArgs(multi.ID, "Multi", alexID))
	if got := all()[0]; got.Name != "Multi" || got.Colour != 1 || len(got.Takers) != 1 {
		t.Errorf("edited: %+v", got)
	}

	id := `{"id":"` + multi.ID + `"}`
	f.must(t, sam, "supplement.remove", id)
	if got := all(); len(got) != 1 {
		t.Errorf("after removal: %+v", got)
	}
	if _, err := f.do(alex, "supplement.update", supplementArgs(multi.ID, "Multi", alexID)); code(err) != NotFound {
		t.Errorf("editing a removed one: %v", err)
	}
	f.must(t, alex, "supplement.restore", id)
	if got := all(); len(got) != 2 || got[0].Name != "Multi" || got[0].Colour != 1 {
		t.Errorf("restored: %+v", got)
	}
}

func TestSupplementKeepsTheIDTheScreenGaveItAndTheServersColour(t *testing.T) {
	t.Parallel()
	f, alexID, _ := pair(t)
	f.must(t, alex, "supplement.create", `{"id":"0af3","colour":3,"name":"Zinc","serving":"tablet","perDay":1,
		"takers":["`+alexID+`"],"amounts":{}}`)

	got := f.see(t, context.Background(), alex).Supplements
	if len(got) != 1 || got[0].ID != "0af3" || got[0].Colour != 0 {
		t.Errorf("%+v", got)
	}
}

func TestSupplementColoursRunOutAsNeutral(t *testing.T) {
	t.Parallel()
	f, alexID, _ := pair(t)
	for _, name := range []string{"a", "b", "c", "d", "e", "f"} {
		f.must(t, alex, "supplement.create", supplementArgs("", name, alexID))
	}
	var colours []int
	for _, s := range f.see(t, context.Background(), alex).Supplements {
		colours = append(colours, s.Colour)
	}
	if !slices.Equal(colours, []int{0, 1, 2, 3, 4, 4}) {
		t.Errorf("colours %v", colours)
	}
}

func TestSupplementRestoredAfterItsColourWasTakenGetsAFreeOne(t *testing.T) {
	t.Parallel()
	f, alexID, _ := pair(t)
	add := func(name string) Supplement {
		return f.must(t, alex, "supplement.create", supplementArgs("", name, alexID)).After.(Supplement)
	}
	// Restored is taken away and brought back once another has its colour.
	restored := func(s Supplement, newcomer string) int {
		id := `{"id":"` + s.ID + `"}`
		f.must(t, alex, "supplement.remove", id)
		add(newcomer)
		after := f.must(t, alex, "supplement.restore", id).After.(Supplement)
		for _, sent := range f.see(t, context.Background(), alex).Supplements {
			if sent.ID == s.ID && sent.Colour != after.Colour {
				t.Errorf("sent colour %d, told %d", sent.Colour, after.Colour)
			}
		}
		return after.Colour
	}

	first := add("a")
	add("b")
	if got := restored(first, "c"); got != 2 {
		t.Errorf("colour %d, want the free 2", got)
	}
	last := add("d")
	if got := restored(last, "e"); got != supplementColours {
		t.Errorf("colour %d with none free, want neutral", got)
	}
}

func TestSupplementThatMakesNoSenseIsRefused(t *testing.T) {
	t.Parallel()
	f, alexID, _ := pair(t)
	good := `"name":"Zinc","serving":"tablet","perDay":1,"takers":["` + alexID + `"],"amounts":{}`
	with := func(old, new string) string { return "{" + strings.Replace(good, old, new, 1) + "}" }
	var nutrients []string
	for i := range 65 {
		nutrients = append(nutrients, `"n`+strconv.Itoa(i)+`":1`)
	}
	for name, args := range map[string]string{
		"no name":         with(`"Zinc"`, `" "`),
		"a long name":     with(`"Zinc"`, `"`+strings.Repeat("z", 61)+`"`),
		"a long serving":  with(`"tablet"`, `"`+strings.Repeat("z", 25)+`"`),
		"none a day":      with(`"perDay":1`, `"perDay":0`),
		"21 a day":        with(`"perDay":1`, `"perDay":21`),
		"half a day":      with(`"perDay":1`, `"perDay":1.5`),
		"nobody takes it": with(`["`+alexID+`"]`, `[]`),
		"a stranger":      with(`["`+alexID+`"]`, `["nobody"]`),
		"a negative":      with(`{}`, `{"zinc":-1}`),
		"a huge amount":   with(`{}`, `{"zinc":1000001}`),
		"too many":        with(`{}`, "{"+strings.Join(nutrients, ",")+"}"),
		"one stranger":    with(`["`+alexID+`"]`, `["`+alexID+`","nobody"]`),
		"a malformed id":  with(`"amounts":{}`, `"amounts":{},"id":"a/b"`),
	} {
		if _, err := f.do(alex, "supplement.create", args); code(err) != Invalid {
			t.Errorf("%s: %v", name, err)
		}
	}
	// The same with nothing wrong is taken.
	f.must(t, alex, "supplement.create", "{"+good+`,"id":"mine"}`)
	if _, err := f.do(alex, "supplement.create", "{"+good+`,"id":"mine"}`); code(err) != Invalid {
		t.Errorf("an id in use: %v", err)
	}
	for _, typ := range []string{"supplement.remove", "supplement.restore"} {
		if _, err := f.do(alex, typ, `{"id":"nothing"}`); code(err) != NotFound {
			t.Errorf("%s: %v", typ, err)
		}
	}
}

func TestSupplementUpdateKeepsWhatItDoesNotName(t *testing.T) {
	t.Parallel()
	f, alexID, _ := pair(t)
	f.must(t, alex, "supplement.create", supplementArgs("zinc", "Zinc", alexID))

	f.must(t, alex, "supplement.update", `{"id":"zinc","name":"Zink"}`)

	got := f.see(t, context.Background(), alex).Supplements[0]
	if got.Name != "Zink" || got.Serving != "tablet" || got.PerDay != 2 || got.Amounts["vitaminD"] != 3.75 ||
		!slices.Equal(got.Takers, []string{alexID}) {
		t.Errorf("%+v", got)
	}
}

func TestSupplementEditOverANewerChangeOfTheSameFieldIsRefusedAndWritesNothing(t *testing.T) {
	t.Parallel()
	f, alexID, samID := pair(t)
	f.must(t, alex, "supplement.create", supplementArgs("zinc", "Zinc", alexID))
	f.must(t, sam, "supplement.update", `{"id":"zinc","takers":["`+alexID+`","`+samID+`"],
		"amounts":{"zinc":5},"perDay":3,"serving":"drop","name":"Zink"}`)
	saved := f.see(t, context.Background(), alex).Supplements[0]

	for field, was := range map[string]string{
		"name": `"Zinc"`, "serving": `"tablet"`, "perDay": `2`,
		"takers": `["` + alexID + `"]`, "amounts": `{"vitaminD":3.75}`,
	} {
		// The other field still matches, and must not be written either.
		other, kept := "serving", `"drop"`
		if field == other {
			other, kept = "name", `"Zink"`
		}
		_, err := f.do(alex, "supplement.update", `{"id":"zinc","`+field+`":`+was+`,"`+other+`":"mine",
			"was":{"`+field+`":`+was+`,"`+other+`":`+kept+`}}`)
		if code(err) != Changed {
			t.Errorf("%s: %v", field, err)
		}
	}
	if now := f.see(t, context.Background(), alex).Supplements[0]; !reflect.DeepEqual(now, saved) {
		t.Errorf("written: %+v", now)
	}
}

func TestSupplementEditOfAnotherFieldKeepsTheNewerChange(t *testing.T) {
	t.Parallel()
	f, alexID, samID := pair(t)
	f.must(t, alex, "supplement.create", supplementArgs("zinc", "Zinc", alexID))
	f.must(t, sam, "supplement.update", `{"id":"zinc","takers":["`+samID+`"]}`)

	f.must(t, alex, "supplement.update", `{"id":"zinc","perDay":1,"was":{"perDay":2}}`)

	got := f.see(t, context.Background(), alex).Supplements[0]
	if got.PerDay != 1 || !slices.Equal(got.Takers, []string{samID}) {
		t.Errorf("%+v", got)
	}
}

func TestSupplementFormOpenedOnTheSnapshotMatchesWhateverTheOrderOfItsTakers(t *testing.T) {
	t.Parallel()
	f, alexID, samID := pair(t)
	f.must(t, alex, "supplement.create", `{"id":"zinc","name":" Zinc ","serving":"tablet","perDay":2,
		"takers":["`+samID+`","`+alexID+`"],"amounts":{"zinc":5,"vitaminD":3.75}}`)
	opened := f.see(t, context.Background(), alex).Supplements[0]
	slices.Reverse(opened.Takers)
	was := supplementDetails{opened.Name + " ", opened.Serving, opened.PerDay, opened.Takers, opened.Amounts}
	args, err := json.Marshal(struct {
		ID string `json:"id"`
		supplementDetails
		Was supplementDetails `json:"was"`
	}{"zinc", was, was})
	if err != nil {
		t.Fatal(err)
	}

	f.must(t, alex, "supplement.update", string(args))
}

func TestSupplementWasMayOnlyNameWhatIsSent(t *testing.T) {
	t.Parallel()
	f, alexID, _ := pair(t)
	f.must(t, alex, "supplement.create", supplementArgs("zinc", "Zinc", alexID))
	for name, args := range map[string]string{
		"a field not sent": `{"id":"zinc","name":"a","was":{"serving":"tablet"}}`,
		"an unknown field": `{"id":"zinc","name":"a","was":{"colour":0}}`,
	} {
		if _, err := f.do(alex, "supplement.update", args); code(err) != Invalid {
			t.Errorf("%s: %v", name, err)
		}
	}
}
