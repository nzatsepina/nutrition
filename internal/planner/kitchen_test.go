package planner

import (
	"context"
	"fmt"
	"math/rand/v2"
	"slices"
	"strconv"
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
		"Spinach - not-in-plan", "Spinach 300 g might-run-short",
	}
	if !slices.Equal(got, want) {
		t.Errorf("got  %s\nwant %s", strings.Join(got, "; "), strings.Join(want, "; "))
	}
}

func TestKitchenIsAsItBeganOnceEverythingIsUnticked(t *testing.T) {
	t.Parallel()
	for seed := range uint64(8) {
		t.Run(strconv.FormatUint(seed, 10), func(t *testing.T) {
			t.Parallel()
			untickEverything(t, seed)
		})
	}
}

func untickEverything(t *testing.T, seed uint64) {
	h := newHome(t)
	r := rand.New(rand.NewPCG(seed, 1))
	h.dish("Stew", 0, "Rice:200 g", "Salt:to taste", "Milk:1 l", "Eggs:2", "Spinach:100 g", "Oil:5 ml")
	h.dish("Cake", 0, "Rice:1 cup", "Eggs:3", "Milk:200 ml")
	h.meal(1, "Stew")
	h.meal(2, "Cake")
	for _, line := range []string{
		"create Rice pantry level little", "create Milk fridge count 0 packs", "create Eggs fridge count 1",
		"create Salt pantry count 0 kg", "add Salt market 2 packs", "create Bread pantry count 0 packs",
		"create Oil pantry count 0 packs",
		"add Rice market 2 packs", "add Salt delivery", "add Spinach delivery", "add Spinach topup 1 bag",
		"add Bread delivery", "add Bread market 2 loaves", "add Eggs market 2 boxes", "add Milk market",
	} {
		if err := h.run(line); err != nil {
			t.Fatal(line, err)
		}
	}
	_, began := h.state()

	rows := func() []ShopRow { return h.see(t, context.Background(), alex).Shop }
	var trail []string
	send := func(typ string, args map[string]any) {
		trail = append(trail, fmt.Sprint(typ, args))
		if err := h.command("shop."+typ, args); err != nil {
			t.Fatal(trail, err)
		}
	}
	for range 20 {
		all := rows()
		row := all[r.IntN(len(all))]
		if r.IntN(3) == 0 {
			send("untick", map[string]any{"row": row.Row})
			continue
		}
		seen := strings.TrimSpace(row.Amount + " " + row.Unit)
		if r.IntN(4) == 0 && row.Unit == "g" {
			seen = "50 g"
		}
		send("tick", map[string]any{"row": row.Row, "amount": seen})
	}
	// A row can drop off the list while another row's purchase covers it, so go round again.
	for range 4 {
		all := rows()
		r.Shuffle(len(all), func(i, j int) { all[i], all[j] = all[j], all[i] })
		for _, row := range all {
			send("untick", map[string]any{"row": row.Row})
		}
	}

	var open int
	if err := h.db.QueryRow("SELECT count(*) FROM purchase").Scan(&open); err != nil {
		t.Fatal(err)
	}
	if _, after := h.state(); after != began || open != 0 {
		t.Fatalf("%d purchases left\nbegan %s\nended %s\n%s", open, began, after, strings.Join(trail, "\n"))
	}
}
