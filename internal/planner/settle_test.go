package planner

import (
	"context"
	"fmt"
	"testing"
)

func TestSettlePublishesPassedDaysOnceAndLeavesTheKitchen(t *testing.T) {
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
	// Three days pass with the app off.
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
	want := "Eggs fridge 5; Flour pantry 0.9 kg; Milk fridge 3 packs; Rice pantry some"
	if _, kitchen := h.state(); kitchen != want {
		t.Errorf("kitchen %q", kitchen)
	}
	if got := h.text(t, "SELECT settled_through FROM household"); got != "2030-03-15" {
		t.Errorf("settled through %s", got)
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
