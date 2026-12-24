package planner

import (
	"context"
	"fmt"
	"testing"
)

func TestSettleTakesPassedDaysFromCountedItemsOnce(t *testing.T) {
	t.Parallel()
	h := newHome(t)
	h.dish("Stew", 4, "Flour:1.2 kg", "Rice:100 g", "Eggs:8", "Milk:1 l")
	for _, day := range []int{0, 1, 2} {
		h.meal(day, "Stew")
	}
	for _, line := range []string{
		"create Flour pantry count 0.9 kg", "create Rice pantry level some", "create Eggs fridge count 5",
		"create Milk fridge count 3 packs",
	} {
		if err := h.run(line); err != nil {
			t.Fatal(line, err)
		}
	}
	// Three days pass with the app off; one member eats a quarter of the dish each day.
	h.clock = h.clock.AddDate(0, 0, 3)
	heard, stop := h.Subscribe()
	defer stop()
	before := h.text(t, "SELECT revision FROM household")
	for range 2 {
		if err := h.Settle(context.Background()); err != nil {
			t.Fatal(err)
		}
	}
	after := h.text(t, "SELECT revision FROM household")
	if len(heard) != 1 || after == before || fmt.Sprint(<-heard) != after {
		t.Errorf("revision %s then %s", before, after)
	}
	want := "Eggs fridge 0; Flour pantry 0 kg; Milk fridge 3 packs; Rice pantry some"
	if _, kitchen := h.state(); kitchen != want {
		t.Errorf("kitchen %q", kitchen)
	}
	if got := h.text(t, "SELECT settled_through FROM household"); got != "2030-03-15" {
		t.Errorf("settled through %s", got)
	}

	// A passed day edited later leaves the kitchen alone.
	if err := h.run("set Flour amount 1"); err != nil {
		t.Fatal(err)
	}
	h.meal(-1, "Stew")
	if _, kitchen := h.state(); kitchen != "Eggs fridge 0; Flour pantry 1 kg; Milk fridge 3 packs; Rice pantry some" {
		t.Errorf("kitchen %q", kitchen)
	}
}

func TestSettleAfterARefusedCommandStillHappensOnce(t *testing.T) {
	t.Parallel()
	h := newHome(t)
	h.dish("Stew", 0, "Eggs:2")
	h.meal(0, "Stew")
	h.steps(
		step{do: "create Eggs fridge count 5", kitchen: "Eggs fridge 5"},
		step{do: "wait 0", kitchen: "Eggs fridge 5"},
	)
	h.clock = h.clock.AddDate(0, 0, 1)
	if _, err := h.do(alex, "kitchen.remove", `{"id":"nothing"}`); code(err) != NotFound {
		t.Fatal(err)
	}
	for range 2 {
		if _, kitchen := h.state(); kitchen != "Eggs fridge 3" {
			t.Errorf("kitchen %q", kitchen)
		}
	}
}

func TestSettleLeavesNoItemShortByARoundingTrace(t *testing.T) {
	t.Parallel()
	h := newHome(t)
	h.dish("Stew", 3, "Rice:200 g")
	for day := range 3 {
		h.meal(day, "Stew")
	}
	h.state()
	if err := h.run("tick Rice"); err != nil {
		t.Fatal(err)
	}
	h.clock = h.clock.AddDate(0, 0, 2)

	// 66.666 g are left for a meal that asks for 66.67 g.
	if got := h.see(t, context.Background(), alex).Kitchen[0].Standing; got != StandingEnough {
		t.Errorf("standing %s", got)
	}
}

func TestSettleForgetsAClosedPurchaseAfterThirtyDays(t *testing.T) {
	t.Parallel()
	h := newHome(t)
	kitchen := "Tea pantry plenty"
	h.steps(
		step{do: "add Tea delivery", list: "-+ Tea delivery"},
		step{do: "tick Tea", list: "x+ Tea delivery", kitchen: "Tea pantry plenty"},
		step{do: "wait 30", kitchen: kitchen},
		step{do: "untick Tea", kitchen: kitchen, refused: TooLate},
		step{do: "wait 1", kitchen: kitchen},
		step{do: "untick Tea", kitchen: kitchen},
	)
	if got := h.text(t, "SELECT count(*) FROM purchase"); got != "0" {
		t.Errorf("%s purchases kept", got)
	}
}
