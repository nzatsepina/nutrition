package planner

import (
	"context"
	"maps"
	"slices"
	"strings"
	"testing"
)

func TestKitchenSequences(t *testing.T) {
	t.Parallel()
	for name, steps := range map[string][]step{
		"three steps of 0.3 use up 0.9 kg exactly": {
			{do: "create Flour pantry count 0.9 kg", kitchen: "Flour pantry 0.9 kg"},
			{do: "step Flour 0.9 0.6", kitchen: "Flour pantry 0.6 kg"},
			{do: "step Flour 0.6 0.3", kitchen: "Flour pantry 0.3 kg"},
			{do: "step Flour 0.3 0", kitchen: "Flour pantry 0 kg"},
		},
		"a step applies its difference once and stops at nothing": {
			{do: "create Eggs fridge count 6", kitchen: "Eggs fridge 6"},
			{do: "step Eggs 6 5", kitchen: "Eggs fridge 5"},
			{do: "step Eggs 6 7", kitchen: "Eggs fridge 6"},
			{do: "step Eggs 9 0", kitchen: "Eggs fridge 0"},
		},
		"a number with a floating point tail is kept to the nearest thousandth": {
			{do: "create Flour pantry count 2.2 packs", kitchen: "Flour pantry 2.2 packs"},
			{do: "step Flour 2.2 1.2000000000000002", kitchen: "Flour pantry 1.2 packs"},
			{do: "set Flour amount 0.30000000000000004", kitchen: "Flour pantry 0.3 packs"},
			{do: "set Flour unit kg", kitchen: "Flour pantry 0.3 kg"},
			{do: "set Flour amount 1.2345004", kitchen: "Flour pantry 1.2345 kg"},
		},
		"a typed quantity is absolute, and a unit of the same family converts": {
			{do: "create Flour pantry count 2 kg", kitchen: "Flour pantry 2 kg"},
			{do: "set Flour amount 1.5", kitchen: "Flour pantry 1.5 kg"},
			{do: "set Flour unit g", kitchen: "Flour pantry 1500 g"},
			{do: "set Flour name Rye", kitchen: "Rye pantry 1500 g"},
		},
		"a typed amount over one the kitchen no longer holds is refused": {
			{do: "create Flour pantry count 2 kg", kitchen: "Flour pantry 2 kg"},
			{do: "step Flour 2 1.5", kitchen: "Flour pantry 1.5 kg"},
			{do: "type Flour 2 3", kitchen: "Flour pantry 1.5 kg", refused: Changed},
			{do: "type Flour 1.5000000000000002 3", kitchen: "Flour pantry 3 kg"},
		},
		"an item changes between counted and by level": {
			{do: "create Rice pantry level little", kitchen: "Rice pantry little"},
			{do: "step Rice 1 2", kitchen: "Rice pantry little", refused: Changed},
			{do: "set Rice amount 2", kitchen: "Rice pantry little", refused: Changed},
			{do: "set Rice kind count", kitchen: "Rice pantry 0"},
			{do: "set Rice level some", kitchen: "Rice pantry 0", refused: Changed},
			{do: "set Rice kind level", kitchen: "Rice pantry some"},
		},
		"what cannot be kept is refused": {
			{do: "create Rice cellar level little", refused: Invalid},
			{do: "create Rice pantry level lots", refused: Invalid},
			{do: "create Rice pantry count 1e3", refused: Invalid},
			{do: "create Rice pantry count -1", refused: Invalid},
			{do: "create Rice pantry count 1 of 500 g", refused: Invalid},
			{do: "step Rice 1 2", refused: NotFound},
		},
		"a removed item comes back": {
			{do: "create Tea pantry level some", kitchen: "Tea pantry some"},
			{do: "drop Tea"},
			{do: "drop Tea"},
			{do: "set Tea level none", refused: NotFound},
			{do: "restore Tea", kitchen: "Tea pantry some"},
			{do: "restore Tea", kitchen: "Tea pantry some"},
			{do: "create Tea pantry level some", kitchen: "Tea pantry some", refused: Exists},
		},
	} {
		t.Run(name, func(t *testing.T) {
			t.Parallel()
			newHome(t).steps(steps...)
		})
	}
}

func TestKitchenItemsSayWhatThePlanUsesAndHowTheyStand(t *testing.T) {
	t.Parallel()
	h := newHome(t)
	h.dish("Stew", 0, "Apple:3", "Beet:4", "Milk:400 ml", "Rice:200 g", "Oats:50 g", "Flour:1 kg", "Salt:to taste",
		"Cream:1 l", "Spinach:300 g", "Kale:4")
	h.meal(1, "Stew")
	for _, line := range []string{
		"create Apple fridge count 5", "create Beet fridge count 1", "create Milk fridge count 0 l",
		"create Rice pantry level little", "create Oats pantry level plenty", "create Flour pantry level none",
		"create Salt pantry count 0 g", "create Cream fridge count 1 packs", "create Peas freezer count 1 bags",
		"create Kale fridge count 0.002",
	} {
		if err := h.run(line); err != nil {
			t.Fatal(line, err)
		}
	}
	// A second item of the same name in a unit that does not compare.
	h.exec("INSERT INTO kitchen (id, name, place, kind, amount) VALUES ('spinach-g', 'Spinach', 'fridge', 'count', 100000)")
	h.exec("INSERT INTO kitchen (id, name, place, kind, amount, unit) VALUES ('spinach-bag', 'Spinach', 'fridge', 'count', 1000, 'bag')")
	h.exec("UPDATE kitchen SET unit = 'g' WHERE id = 'spinach-g'")

	var got []string
	for _, k := range h.see(t, context.Background(), alex).Kitchen {
		need := "-"
		if k.Need != nil {
			need = *k.Need
		}
		got = append(got, k.Name+" "+need+" "+k.Standing)
	}
	want := []string{
		"Apple 3 enough", "Beet 4 might-run-short", "Cream 1 l enough", "Flour some buy-more", "Kale 4 buy-more", "Milk 400 ml buy-more",
		"Oats some enough", "Peas - not-in-plan", "Rice some might-run-short", "Salt to taste buy-more",
		"Spinach 300 g buy-more", "Spinach 300 g might-run-short",
	}
	if !slices.Equal(got, want) {
		t.Errorf("got  %s\nwant %s", strings.Join(got, "; "), strings.Join(want, "; "))
	}
}

func TestKitchenSaysEnoughOnlyWhenTheListAsksForNoneOfIt(t *testing.T) {
	t.Parallel()
	h := newHome(t)
	h.dish("Bread", 0, "Flour:500 g", "Flour:2 scoops")
	h.meal(1, "Bread")
	h.exec(`INSERT INTO kitchen (id, name, place, kind, amount, unit, level) VALUES
		('level', 'Flour', 'pantry', 'level', NULL, '', 'none'), ('packs', 'Flour', 'pantry', 'count', 0, 'packs', NULL)`)
	stand := func() map[string]string {
		h.state()
		stands := map[string]string{}
		for _, k := range h.see(t, context.Background(), alex).Kitchen {
			stands[k.ID] = *k.Need + " " + k.Standing
		}
		return stands
	}
	stand()
	for _, sc := range []struct {
		tick string
		want map[string]string
	}{
		{"tick Flour/500", map[string]string{"level": "some might-run-short", "packs": "2 scoops buy-more"}},
		{"tick Flour/2", map[string]string{"level": "some enough", "packs": "500 g enough"}},
	} {
		if err := h.run(sc.tick); err != nil {
			t.Fatal(sc.tick, err)
		}
		if got := stand(); !maps.Equal(got, sc.want) {
			t.Errorf("%s: got %v, want %v", sc.tick, got, sc.want)
		}
	}
}

func TestKitchenItemByLevelIsEnoughWhenTheListAsksForNoneOfIt(t *testing.T) {
	t.Parallel()
	h := newHome(t)
	h.dish("Bread", 0, "Flour:500 g", "Flour:2 scoops")
	h.meal(1, "Bread")
	h.exec(`INSERT INTO kitchen (id, name, place, kind, amount, unit, level) VALUES
		('level', 'Flour', 'pantry', 'level', NULL, '', 'none'), ('grams', 'Flour', 'pantry', 'count', 800000, 'g', NULL)`)
	s := h.see(t, context.Background(), alex)
	for _, k := range s.Kitchen {
		if k.Standing != StandingEnough || len(s.Shop) > 0 {
			t.Errorf("%s: %s, list %+v", k.ID, k.Standing, s.Shop)
		}
	}
}

func TestKitchenTypedAmountGoesWithTheUnitItWasShownIn(t *testing.T) {
	t.Parallel()
	h := newHome(t)
	h.steps(step{do: "create Oats pantry count 2 packs", kitchen: "Oats pantry 2 packs"})
	for args, want := range map[string]Code{
		`{"id":"item-Oats","amount":3,"was":2}`:                                                 Invalid,
		`{"id":"item-Oats","amount":3,"was":2,"wasUnit":"kg"}`:                                  Changed,
		`{"id":"item-Oats","amount":3,"was":2,"wasUnit":""}`:                                    Changed,
		`{"id":"item-Oats","kind":"count","amount":3,"unit":"kg"}`:                              Changed, // seen by level
		`{"id":"item-Oats","kind":"count","amount":3,"unit":"packs","was":1,"wasUnit":"packs"}`: Changed,
	} {
		if _, err := h.do(alex, "kitchen.update", args); code(err) != want {
			t.Errorf("%s: %v, want %s", args, err, want)
		}
	}
	if _, kitchen := h.state(); kitchen != "Oats pantry 2 packs" {
		t.Errorf("kitchen %q", kitchen)
	}
}

func TestALevelIsSetOverTheOneATickMadeItShow(t *testing.T) {
	t.Parallel()
	for tick, shown := range map[string]string{"tick Flour": LevelPlenty, "tick Flour 100 g": LevelLittle} {
		h := newHome(t)
		h.dish("Stew", 0, "Flour:500 g")
		h.meal(1, "Stew")
		h.steps(step{do: "create Flour pantry level little", list: "- Flour 500 g delivery", kitchen: "Flour pantry little"})
		if err := h.run(tick); err != nil {
			t.Fatal(tick, err)
		}
		if _, err := h.do(alex, "kitchen.update", `{"id":"item-Flour","level":"none","wasLevel":"`+shown+`"}`); err != nil {
			t.Errorf("%s: %v", tick, err)
		}
		if list, kitchen := h.state(); kitchen != "Flour pantry none" || !strings.HasPrefix(list, "- Flour 500 g") {
			t.Errorf("%s: list %q, kitchen %q", tick, list, kitchen)
		}
	}
}

func TestTypingTheSameAmountIsAChangeWhenItClearsWhatWasTicked(t *testing.T) {
	t.Parallel()
	h := newHome(t)
	h.dish("Bread", 0, "Flour:1 kg")
	h.meal(1, "Bread")
	h.steps(
		step{do: "create Wheat pantry count 200 g", list: "- Flour 1 kg delivery", kitchen: "Wheat pantry 200 g"},
		step{do: "set Wheat name Flour", list: "- Flour 800 g delivery", kitchen: "Flour pantry 200 g"},
		step{do: "drop Wheat", list: "- Flour 1 kg delivery"},
		step{do: "create Flour pantry level little", list: "- Flour 1 kg delivery", kitchen: "Flour pantry little"},
		step{do: "tick Flour", list: "x Flour 1 kg delivery", kitchen: "Flour pantry plenty"},
		step{do: "restore Wheat", list: "x Flour 1 kg delivery", kitchen: "Flour pantry 200 g; Flour pantry plenty"},
	)
	before := h.see(t, context.Background(), alex).Revision
	for _, changed := range []bool{true, false} { // the second time nothing is left to clear
		r, err := h.do(alex, "kitchen.update", `{"id":"item-Wheat","amount":200,"was":200,"wasUnit":"g"}`)
		if err != nil {
			t.Fatal(err)
		}
		if r.Changed != changed || (r.Revision > before) != changed {
			t.Errorf("changed %v, revision %d after %d, want changed %v", r.Changed, r.Revision, before, changed)
		}
		before = r.Revision
	}
}

func TestKitchenChangeGoesWithWhatWasRead(t *testing.T) {
	t.Parallel()
	h := newHome(t)
	h.steps(
		step{do: "create Flour pantry count 5 kg", kitchen: "Flour pantry 5 kg"},
		step{do: "create Oil pantry level none", kitchen: "Flour pantry 5 kg; Oil pantry none"},
	)
	for args, want := range map[string]Code{
		`{"id":"item-Flour","kind":"level","level":"little","was":2,"wasUnit":"kg"}`: Changed,
		`{"id":"item-Flour","unit":"l","was":5,"wasUnit":"g"}`:                       Changed,
		`{"id":"item-Flour","level":"little","kind":"level","wasLevel":"some"}`:      Changed,
		`{"id":"item-Oil","level":"some","wasLevel":"little"}`:                       Changed,
		`{"id":"item-Oil","useSoon":true,"was":1,"wasUnit":""}`:                      Changed,
	} {
		if _, err := h.do(alex, "kitchen.update", args); code(err) != want {
			t.Errorf("%s: %v, want %s", args, err, want)
		}
	}
	if _, kitchen := h.state(); kitchen != "Flour pantry 5 kg; Oil pantry none" {
		t.Errorf("kitchen %q", kitchen)
	}
}
