package planner

import (
	"context"
	"encoding/json"
	"strings"
	"testing"

	"github.com/nzatsepina/nutrition/internal/amount"
)

func TestCupsAndSpoonsOfKnownFoodAreReadInItsBaseUnit(t *testing.T) {
	t.Parallel()
	for _, c := range []struct{ name, text, want string }{
		{"Flour", "2 cups", "335 g"},
		{"Plain flours, sifted", "1 cup, sifted", "167.5 g"},
		{"Flour (strong)", "1 Cup", "167.5 g"},
		{"Brown sugar", "1 tbsp", "14.25 g"},
		{"Sea salt", "1 1/2 tsp", "10.35 g"},
		{"Honey", "2 tablespoons", "43.5 g"},
		{"Butter", "2 Tbsp.", "30 g"},
		{"Peanut butter", "1 cup", "287.5 g"},
		{"Smooth almond butter", "1 cup", "287.5 g"},
		{"Cashew butter", "1 cup", "287.5 g"},
		{"Hazelnut butter", "1 cup", "287.5 g"},
		{"Mixed nut butter", "1 cup", "287.5 g"},
		{"Basmati rice", "1 cup", "212.5 g"},
		{"Rolled oats", "1 cup", "175 g"},
		{"Tomato paste", "1 tbsp", "20.25 g"},
		{"Guava paste", "1 cup", "425 g"},
		{"Olive oil", "3 tbsp", "45 ml"},
		{"Milk", "1-2 cups", "500 ml"},
		{"Water", "1/3 cup", "83.34 ml"},
		{"Sour cream", "1 cup", "250 ml"},
		{"Rice vinegar", "1 teaspoon", "5 ml"},
		{"Chicken stock", "2 cups", "500 ml"},
		{"Beef broth", "2 cups", "500 ml"},
		{"Soy sauce", "1 tsp", "5 ml"},
		{"Lemon juice", "2 tbsps", "30 ml"},
		// What the table does not hold, and other units, stay as they are written.
		{"Quinoa", "1 cup", "1 cup"},
		{"Ground cumin", "1 tsp", "1 tsp"},
		{"Flour tortillas", "2 cups", "2 cups"},
		{"Flour", "2 heaped cups", "2 heaped cups"},
		{"Flour", "2 bags", "2 bags"},
		{"Flour", "0.5 kg", "500 g"},
		{"Milk", "3", "3"},
		{"Flour", "some cups", "none"},
	} {
		got := "none"
		if q, exact, ok := measure(c.name, c.text); ok {
			got = q.String()
			if sum := toHundredths(exact); inUnit(sum, q.Unit).String() != got && c.text != "1/3 cup" {
				t.Errorf("%s, %s: %s, and %d exactly", c.name, c.text, got, sum)
			}
		}
		if got != c.want {
			t.Errorf("%s, %s: %s, want %s", c.name, c.text, got, c.want)
		}
	}
}

func TestPackIsTheNextUsualSize(t *testing.T) {
	t.Parallel()
	for _, c := range []struct{ asked, want string }{
		{"0 g", "0 g"}, {"0.01 g", "10 g"}, {"10 g", "10 g"}, {"10.01 g", "25 g"}, {"45 ml", "50 ml"}, {"51 g", "100 g"},
		{"101 g", "250 g"}, {"251 g", "500 g"}, {"510 g", "750 g"}, {"800 g", "1 kg"}, {"1 l", "1 l"}, {"1.01 l", "1.5 l"},
		{"3.6 kg", "4 kg"}, {"1000000 kg", "1000000 kg"}, {"2.67", "3"}, {"3", "3"}, {"0.67 packs", "1 pack"}, {"1.2 cans", "2 cans"},
	} {
		q, _ := amount.Read(c.asked)
		if got := pack(q).String(); got != c.want {
			t.Errorf("%s is bought as %s, want %s", c.asked, got, c.want)
		}
	}
}

func TestOneFoodIsOneRowBoughtInAUsualPack(t *testing.T) {
	t.Parallel()
	bread := func(h *home) {
		h.dish("Bread", 0, "Flour:500 g")
		h.dish("Cake", 0, "Flour:2 cups")
		h.dish("Stew", 0, "Flour:165 g")
		h.dish("Soup", 0, "Flour:300 g")
		h.meal(1, "Bread")
		h.meal(3, "Cake")
	}
	for name, sc := range map[string]struct {
		setup func(h *home)
		steps []step
	}{
		"grams and cups are one row, and what is left of the pack is there for a plan that grows": {
			bread,
			[]step{
				{do: "look", list: "- Flour 835 g delivery", buy: "1 kg"},
				{do: "buy Flour", list: "x Flour 1 kg delivery", buy: "1 kg", kitchen: "Flour pantry 1000 g"},
				{do: "meal 3 Stew", list: "x Flour 1 kg delivery", buy: "1 kg", kitchen: "Flour pantry 1000 g"},
				{do: "meal 3 Soup", list: "- Flour 300 g delivery", buy: "500 g", kitchen: "Flour pantry 1000 g"},
				{do: "untick Flour", list: "- Flour 1.3 kg delivery", buy: "1.5 kg"},
			},
		},
		"the rest of a pack is used before more is asked for": {
			bread,
			[]step{
				{do: "buy Flour", list: "x Flour 1 kg delivery", buy: "1 kg", kitchen: "Flour pantry 1000 g"},
				{do: "wait 4", kitchen: "Flour pantry 165 g"},
				{do: "meal 8 Bread", list: "- Flour 335 g delivery", buy: "500 g", kitchen: "Flour pantry 165 g"},
			},
		},
		"a tick that saw a larger pack than is needed by now buys the pack for what is": {
			func(h *home) { bread(h); h.exec("DELETE FROM meal"); h.meal(1, "Soup") },
			[]step{{do: "tick Flour 1 kg", list: "x Flour 500 g delivery", buy: "500 g", kitchen: "Flour pantry 500 g"}},
		},
		"less than the pack may be bought": {
			bread,
			[]step{
				{do: "tick Flour 300 g", list: "- Flour 535 g delivery", buy: "750 g", kitchen: "Flour pantry 300 g"},
				{do: "buy Flour", list: "x Flour 1.05 kg delivery", buy: "1.05 kg", kitchen: "Flour pantry 1050 g"},
			},
		},
		"a pack fills the need, then what was added, and the rest is the kitchen's": {
			func(h *home) { bread(h); h.exec("DELETE FROM meal"); h.meal(1, "Soup") },
			[]step{
				{do: "add Flour - 300 g", list: "-+ Flour 600 g delivery", buy: "750 g"},
				{do: "buy Flour", list: "x+ Flour 750 g delivery", buy: "750 g", kitchen: "Flour pantry 750 g"},
				{do: "untick Flour", list: "-+ Flour 600 g delivery", buy: "750 g"},
				{do: "unplan Soup", list: "-+ Flour 300 g delivery", buy: "300 g"},
			},
		},
		"what is added in cups goes on the row in grams, and in bags on its own": {
			func(h *home) { bread(h); h.exec("DELETE FROM meal"); h.meal(1, "Bread") },
			[]step{
				{do: "add Flour - 2 cups", list: "-+ Flour 835 g delivery", buy: "1 kg"},
				{do: "add Flour - 2 bags", list: "-+ Flour 835 g delivery; -+ Flour 2 bags delivery", buy: "1 kg; 2 bags"},
			},
		},
		"what is typed into the kitchen in cups is held in grams": {
			bread,
			[]step{
				{do: "create Flour pantry count 2 cups", list: "- Flour 500 g delivery", buy: "500 g", kitchen: "Flour pantry 335 g"},
				{do: "set Flour unit tbsp", kitchen: "Flour pantry 3366.75 g"},
			},
		},
		"an item in cups that turns out to be a known food is held in grams too": {
			bread,
			[]step{
				{do: "create Mix pantry count 2 cups", list: "- Flour 835 g delivery", buy: "1 kg", kitchen: "Mix pantry 2 cups"},
				{do: "set Mix name Flour", list: "- Flour 500 g delivery", buy: "500 g", kitchen: "Flour pantry 335 g"},
			},
		},
		"what ticks put into an item in cups is still theirs once it is held in grams": {
			func(h *home) {
				h.dish("Cake", 0, "Mix:2 cups", "Flour:2 scoops")
				h.meal(1, "Cake")
			},
			[]step{
				{do: "look", list: "- Flour 2 scoops delivery; - Mix 2 cups delivery"},
				{do: "tick Mix", list: "- Flour 2 scoops delivery; x Mix 2 cups delivery", kitchen: "Mix pantry 2 cups"},
				{do: "set Mix name Flour", list: "- Flour 2 scoops delivery; - Mix 2 cups delivery", kitchen: "Flour pantry 335 g"},
			},
		},
		"a pack ticked on food kept by level covers up to the pack": {
			bread,
			[]step{
				{do: "create Flour pantry level little", list: "- Flour 835 g delivery", buy: "1 kg", kitchen: "Flour pantry little"},
				{do: "buy Flour", list: "x Flour 1 kg delivery", buy: "1 kg", kitchen: "Flour pantry plenty"},
				{do: "meal 3 Stew", list: "x Flour 1 kg delivery", buy: "1 kg", kitchen: "Flour pantry plenty"},
				{do: "meal 4 Soup", list: "- Flour 300 g delivery", buy: "500 g", kitchen: "Flour pantry plenty"},
				{do: "untick Flour", list: "- Flour 1.3 kg delivery", buy: "1.5 kg", kitchen: "Flour pantry little"},
			},
		},
		"pieces are bought whole, and food outside the table keeps a row for each unit": {
			func(h *home) {
				h.dish("Bake", 3, "Eggs:8")
				h.dish("Bowl", 0, "Quinoa:1 cup", "Quinoa:200 g", "egg:1/3")
				h.meal(1, "Bake")
				h.meal(2, "Bowl")
			},
			[]step{
				{do: "look", list: "- Eggs 3 topup; - Quinoa 200 g delivery; - Quinoa 1 cup delivery", buy: "3; 250 g; 1 cup"},
				{do: "unplan Bowl", list: "- Eggs 2.67 topup", buy: "3"},
			},
		},
	} {
		t.Run(name, func(t *testing.T) {
			t.Parallel()
			h := newHome(t)
			sc.setup(h)
			h.steps(sc.steps...)
		})
	}
}

func TestAStepIsTakenInTheUnitItWasShownIn(t *testing.T) {
	t.Parallel()
	for args, want := range map[string]string{
		`"was":2,"now":1,"unit":"cups"`:    "Flour pantry 167.5 g",
		`"was":2,"now":1,"unit":"cups."`:   "Flour pantry 167.5 g",
		`"was":1,"now":2,"unit":"cups"`:    "Flour pantry 502.5 g",
		`"was":2,"now":1.9,"unit":"kg"`:    "Flour pantry 235 g",
		`"was":335,"now":334,"unit":"g"`:   "Flour pantry 334 g",
		`"was":335,"now":334`:              "Flour pantry 334 g",
		`"was":2,"now":1,"unit":"scoops"`:  "changed",
		`"was":2,"now":1,"unit":""`:        "changed",
		`"was":2,"now":1,"unit":"1 of 10"`: "changed",
	} {
		h := newHome(t)
		h.steps(step{do: "create Flour pantry count 2 cups", kitchen: "Flour pantry 335 g"})
		got := ""
		for range 2 { // sent again as it was, it counts once
			_, err := h.Do(context.Background(), alex, Command{ID: "once", Type: "kitchen.step",
				Args: json.RawMessage(`{"id":"item-Flour",` + args + `}`)})
			if got = string(code(err)); err == nil {
				_, got = h.state()
			}
		}
		if got != want {
			t.Errorf("%s: %s, want %s", strings.ReplaceAll(args, `"`, ""), got, want)
		}
	}
}

// The page may still show what was typed when the next change is made.
func TestAnAmountShownInCupsIsComparedAsItIsHeld(t *testing.T) {
	t.Parallel()
	for args, want := range map[string]string{
		`"amount":3,"was":2,"wasUnit":"cups"`:             "Flour pantry 502.5 g",
		`"amount":3,"unit":"kg","was":2,"wasUnit":"cups"`: "Flour pantry 3 kg",
		`"amount":3,"was":335,"wasUnit":"g"`:              "Flour pantry 3 g",
		`"amount":3,"was":1,"wasUnit":"cups"`:             "changed",
		`"amount":3,"was":2,"wasUnit":"scoops"`:           "changed",
	} {
		h := newHome(t)
		h.steps(step{do: "create Flour pantry count 2 cups", kitchen: "Flour pantry 335 g"})
		got := ""
		if _, err := h.do(alex, "kitchen.update", `{"id":"item-Flour",`+args+`}`); err != nil {
			got = string(code(err))
		} else {
			_, got = h.state()
		}
		if got != want {
			t.Errorf("%s: %s, want %s", strings.ReplaceAll(args, `"`, ""), got, want)
		}
	}
}

func TestCommonVegetablesAreKeptInTheFridgeAndTheSpiceIsNot(t *testing.T) {
	t.Parallel()
	for _, name := range []string{
		"Broccoli", "Mushrooms", "Chestnut mushroom", "Carrots", "Cucumber", "Courgettes", "Peppers", "Red pepper", "Bell pepper",
		"Cauliflower", "White cabbage", "Celery", "Leeks", "Beetroot", "Green beans", "Aubergine", "Brussels sprouts",
	} {
		if got := placeOf(name, ""); got != PlaceFridge {
			t.Errorf("%s is kept in %q", name, got)
		}
	}
	for _, name := range []string{
		"Pepper", "Black pepper", "Ground black pepper", "Cracked black peppers", "Ground red pepper", "Crushed red pepper",
		"Dried mushrooms", "Potatoes", "Onions", "Garlic", "Butternut squash", "Bananas", "Tomatoes",
	} {
		if got := placeOf(name, ""); got == PlaceFridge {
			t.Errorf("%s is kept in the fridge", name)
		}
	}
	for _, name := range []string{"Pickled beetroot", "Pickled cucumbers", "Roasted red peppers", "Roasted peppers"} {
		if got := placeOf(name, ""); got != PlacePantry {
			t.Errorf("%s is kept in %q", name, got)
		}
	}
	if got := placeOf("Roasted chicken", ""); got != PlaceFridge {
		t.Errorf("roasted meat is kept in %q", got)
	}
	if got := placeOf("Carrots", "can"); got != PlacePantry {
		t.Errorf("a can of carrots is kept in %q", got)
	}
}
