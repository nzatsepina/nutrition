package planner

import (
	"context"
	"encoding/json"
	"slices"
	"strings"
	"testing"
)

func TestTenOrdinaryRecipesMakeTheListAPersonWouldWrite(t *testing.T) {
	t.Parallel()
	h := newHome(t)
	h.join()
	h.dish("Pancakes", 2, "Flour:250 grams", "Milk:1/2 litre", "Eggs:2 large", "Butter:1 tbsp", "Salt:a pinch")
	h.dish("Omelette", 2, "Eggs:3", "Cheddar:50 g", "Butter:10 g")
	h.dish("Bolognese", 2, "Minced beef:500 g", "Onion:1 medium", "Garlic:2 cloves", "Chopped tomatoes:1 can",
		"Spaghetti:200 g", "Olive oil:2 tbs")
	h.dish("Curry", 4, "Chicken breast:1 kilo", "Onions:2 large", "Coconut milk:1 can", "Rice:300 gr")
	h.dish("Rice pudding", 2, "Milk:1 litre", "Rice:100 grams", "Sugar:3 tablespoons")
	h.dish("Salad", 2, "Lettuce:1 head", "Olive oil:1 tablespoon", "Lemon:1/2")
	h.dish("Bread", 2, "Flour:1 kilogram", "Yeast:1 sachet", "Salt:2 tsp")
	h.dish("Lentil soup", 2, "Carrots:3 medium", "Onion:1", "Red lentils:200 g", "Vegetable stock:1 litre", "Garlic:1 clove")
	h.dish("Shake", 2, "Bananas:2", "Milk:300 ml", "Honey:1 tsp")
	h.dish("Frittata", 2, "Eggs:4 large", "Potatoes:500 g", "Butter:1 tablespoon", "Parsley:1 handful")
	for day, dishes := range [][]string{
		{"Pancakes"}, {"Omelette", "Bolognese"}, {"Curry", "Rice pudding"}, {"Salad", "Bread"}, {"Lentil soup"}, {"Shake"}, {"Frittata"},
	} {
		for _, dish := range dishes {
			h.meal(day, dish)
		}
	}
	for _, line := range []string{"create Rice pantry count 200 grams", "create Milk fridge count 0.5 litre", "create Salt pantry level some"} {
		if err := h.run(line); err != nil {
			t.Fatal(line, err)
		}
	}
	if err := h.command("kitchen.create", map[string]any{"name": "Olive oil", "place": PlacePantry, "kind": KindLevel, "level": LevelPlenty}); err != nil {
		t.Fatal(err)
	}

	var got []string
	for _, r := range h.see(t, context.Background(), alex).Shop {
		got = append(got, strings.Join([]string{r.Name, strings.TrimSpace(r.Amount + " " + r.Unit), r.Buy, r.List}, ", "))
	}
	want := []string{
		"Bananas, 2, 2, delivery",
		"Butter, 40 g, 50 g, market",
		"Carrots, 3, 3, delivery",
		"Cheddar, 50 g, 50 g, topup",
		"Chicken breast, 500 g, 500 g, topup",
		"Chopped tomatoes, 1 can, 1 can, delivery",
		"Coconut milk, 0.5 can, 1 can, delivery",
		"Eggs, 9, 9, market",
		"Flour, 1.25 kg, 1.5 kg, delivery",
		"Garlic, 3 cloves, 3 cloves, delivery",
		"Honey, 7.25 g, 10 g, delivery",
		"Lemon, 0.5, 1, delivery",
		"Lettuce, 1 head, 1 head, topup",
		"Milk, 1.3 l, 1.5 l, topup",
		"Minced beef, 500 g, 500 g, topup",
		"Onion, 3, 3, delivery",
		"Parsley, 1 handful, 1 handful, market",
		"Potatoes, 500 g, 500 g, delivery",
		"Red lentils, 200 g, 250 g, delivery",
		"Rice, 50 g, 50 g, delivery",
		"Spaghetti, 200 g, 250 g, delivery",
		"Sugar, 42.75 g, 50 g, delivery",
		"Vegetable stock, 1 l, 1 l, delivery",
		"Yeast, 1 sachet, 1 sachet, delivery",
	}
	if !slices.Equal(got, want) {
		t.Errorf("got\n%s\nwant\n%s", strings.Join(got, "\n"), strings.Join(want, "\n"))
	}
}

func TestAUnitWrittenAnotherWayIsTheSameFood(t *testing.T) {
	t.Parallel()
	h := newHome(t)
	h.dish("Bread", 0, "Flour:500 grams", "Eggs:2 large", "Cumin:2 tbs", "Onion:1 medium")
	h.dish("Cake", 0, "Flour:1 kilo", "Eggs:2", "Cumin:1 tablespoon", "Onion:1")
	h.meal(1, "Bread")
	h.meal(1, "Cake")
	h.steps(
		step{do: "look", list: "- Cumin 3 tbsp delivery; - Eggs 4 topup; - Flour 1.5 kg delivery; - Onion 2 delivery"},
		step{do: "create Flour pantry count 5 Grams", list: "- Cumin 3 tbsp delivery; - Eggs 4 topup; - Flour 1.5 kg delivery; - Onion 2 delivery",
			kitchen: "Flour pantry 5 g", buy: "3 tbsp; 4; 1.5 kg; 2"},
	)
}

func TestARowSaysWhatOfItWasAddedAndAddingThatAgainPutsItBack(t *testing.T) {
	t.Parallel()
	for _, c := range []struct{ typed, says string }{
		{"5 kg", `"5 kg"`}, {"1.2345 kg", `"1234.5 g"`}, {"2 bags", `"2 bags"`}, {"1/3", `"0.334"`},
	} {
		h := newHome(t)
		h.dish("Cake", 0, "Sugar:200 g")
		h.meal(1, "Cake")
		if err := h.run("add Sugar - " + c.typed); err != nil {
			t.Fatal(err)
		}
		said := func() (string, string) {
			raw, err := json.Marshal(h.see(t, context.Background(), alex).Shop)
			if err != nil {
				t.Fatal(err)
			}
			var rows []struct {
				Row         string
				Added       bool
				AddedAmount json.RawMessage
			}
			if err := json.Unmarshal(raw, &rows); err != nil {
				t.Fatal(err)
			}
			for _, r := range rows {
				if r.Added {
					return r.Row, string(r.AddedAmount)
				}
				if string(r.AddedAmount) != "null" {
					t.Errorf("%s was not added, and says %s was", r.Row, r.AddedAmount)
				}
			}
			return "", ""
		}
		row, was := said()
		before, _ := h.state()
		if was != c.says {
			t.Errorf("%s added, and the row says %s", c.typed, was)
			continue
		}
		if err := h.command("shop.remove", map[string]any{"row": row}); err != nil {
			t.Fatal(err)
		}
		if list, _ := h.state(); list != "- Sugar 200 g delivery" {
			t.Errorf("without the %s: %s", c.typed, list)
		}
		if err := h.command("shop.add", map[string]any{"name": "Sugar", "amount": json.RawMessage(was)}); err != nil {
			t.Fatal(err)
		}
		if after, _ := h.state(); after != before {
			t.Errorf("put back: %s, want %s", after, before)
		}
		if _, again := said(); again != was {
			t.Errorf("put back %s of %s", again, was)
		}
	}
}

func TestARowIsBoughtForTheFirstDayTheKitchenFallsShort(t *testing.T) {
	t.Parallel()
	h := newHome(t)
	h.dish("Bowl", 0, "Yoghurt:200 g")
	h.meal(0, "Bowl") // Wednesday
	h.meal(2, "Bowl") // Friday
	h.steps(
		step{do: "create Yoghurt fridge count 200 g", list: "- Yoghurt 200 g topup", kitchen: "Yoghurt fridge 200 g"},
		step{do: "step Yoghurt 200 190", list: "- Yoghurt 210 g market", kitchen: "Yoghurt fridge 190 g"},
		step{do: "step Yoghurt 190 400", kitchen: "Yoghurt fridge 400 g"},
	)
}

func TestWhatATickBuysIsPutWhereTheFoodIsKept(t *testing.T) {
	t.Parallel()
	for food, want := range map[string]string{
		"Milk:1 l": PlaceFridge, "Chicken thighs, boneless:500 g": PlaceFridge, "Greek yoghurt:200 g": PlaceFridge, "Eggs:6": PlaceFridge,
		"Fresh thyme:2 sprigs": PlaceFridge, "Butter:50 g": PlaceFridge,
		"Flour:1 kg": PlacePantry, "Peanut butter:1 jar": PlacePantry, "Chicken stock:1 l": PlacePantry, "Coconut milk:400 ml": PlacePantry,
		"Egg noodles:200 g": PlacePantry, "Tuna, tinned:1": PlacePantry, "Salmon:2 cans": PlacePantry, "Dried mint:1 tsp": PlacePantry,
		"Frozen fish:2": PlaceFreezer,
		// Not known, so by the list: the market's goes in the fridge.
		"Dragon fruit:1": PlaceFridge,
	} {
		h := newHome(t)
		name, _, _ := strings.Cut(food, ":")
		h.dish("Dish", 0, food)
		h.meal(1, "Dish")
		row := h.see(t, context.Background(), alex).Shop[0]
		if unknown := strings.HasPrefix(food, "Dragon"); (row.List == ListDelivery) != (want != PlaceFridge || unknown) {
			t.Errorf("%s is on the %s list", food, row.List)
		}
		if err := h.command("shop.move", map[string]any{"row": row.Row, "list": ListMarket}); err != nil {
			t.Fatal(err)
		}
		if err := h.command("shop.tick", map[string]any{"row": row.Row, "amount": row.Buy}); err != nil {
			t.Fatal(err)
		}
		if got := h.see(t, context.Background(), alex).Kitchen[0]; got.Place != want {
			t.Errorf("%s is put in the %s", name, got.Place)
		}
	}
}

func TestFoodPlannedInAnotherUnitIsInThePlan(t *testing.T) {
	t.Parallel()
	h := newHome(t)
	h.dish("Pilaf", 0, "Rice:300 g")
	h.meal(1, "Pilaf")
	for _, line := range []string{"create Rice pantry count 1 pack", "create Rice pantry count 100 g"} {
		h.ids["Rice"] = ""
		if err := h.command("kitchen.create", map[string]any{"name": "Rice", "place": PlacePantry, "kind": KindCount, "amount": 100,
			"unit": strings.Fields(line)[5]}); err != nil {
			t.Fatal(err)
		}
	}
	for _, k := range h.see(t, context.Background(), alex).Kitchen {
		if k.Need == nil || *k.Need != "300 g" || k.Standing != map[string]string{"g": StandingMightRunShort, "pack": StandingBuyMore}[k.Unit] {
			t.Errorf("%v %s: %v, %s", *k.Amount, k.Unit, k.Need, k.Standing)
		}
	}
}

func TestAWordForAUnitIsBoughtWholeAndWrittenForOne(t *testing.T) {
	t.Parallel()
	h := newHome(t)
	h.dish("Stew", 3, "Cabbage:1 head", "Beans:1 1/2 cans", "Kale:3 handfuls")
	h.meal(1, "Stew")
	h.steps(
		step{do: "look", list: "- Beans 0.5 cans delivery; - Cabbage 0.33 head delivery; - Kale 1 handful delivery",
			buy: "1 can; 1 head; 1 handful"},
	)
}

func TestACountOfPiecesIsReadWithOrWithoutTheWord(t *testing.T) {
	t.Parallel()
	for _, c := range []struct{ held, said, want string }{
		{"", "pieces", "Eggs fridge 10"}, {"pieces", "", "Eggs fridge 10 pieces"}, {"", "packs", ""},
	} {
		h := newHome(t)
		if err := h.run("create Eggs fridge count 12 " + c.held); err != nil {
			t.Fatal(err)
		}
		_, err := h.do(alex, "kitchen.update", `{"id":"item-Eggs","amount":10,"was":12,"wasUnit":"`+c.said+`"}`)
		if _, kitchen := h.state(); err == nil && kitchen != c.want || err != nil && (c.want != "" || code(err) != Changed) {
			t.Errorf("%q read as %q: %v, kitchen %s", c.held, c.said, err, kitchen)
		}
	}
}
