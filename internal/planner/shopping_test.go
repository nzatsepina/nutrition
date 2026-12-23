package planner

import (
	"context"
	"encoding/json"
	"fmt"
	"slices"
	"strconv"
	"strings"
	"testing"
	"time"
)

// home is a household driven by short lines, such as "tick Rice" or "wait 1".
type home struct {
	*fixture
	t       *testing.T
	members int
	rows    map[string]ShopRow // by name, as last seen
	units   map[string]string  // of counted kitchen items by name, as last seen
	ids     map[string]string  // kitchen and dish ids by name
	buys    []string           // of each row, as last seen
}

func newHome(t *testing.T) *home {
	t.Helper()
	h := &home{fixture: newFixture(t), t: t, rows: map[string]ShopRow{}, units: map[string]string{}, ids: map[string]string{}}
	h.exec("PRAGMA synchronous = OFF") // nothing here has to survive a crash
	h.join()
	return h
}

func (h *home) join() {
	h.members++
	h.clock = h.clock.Add(time.Second)
	h.see(h.t, context.Background(), []string{alex, sam, "robin@example.com"}[h.members-1])
}

// dish stores a dish, with no portions when serves is 0. Ingredients are written "name:amount".
func (h *home) dish(name string, serves int, ingredients ...string) {
	h.t.Helper()
	list := []Ingredient{}
	for _, line := range ingredients {
		n, a, _ := strings.Cut(line, ":")
		list = append(list, Ingredient{Name: n, Amount: a})
	}
	raw, err := json.Marshal(list)
	if err != nil {
		h.t.Fatal(err)
	}
	var portions any
	if serves > 0 {
		portions = serves
	}
	h.ids[name] = "dish-" + name
	h.exec("INSERT INTO dish (id, name, serves, ingredients) VALUES (?, ?, ?, ?)", h.ids[name], name, portions, string(raw))
}

func (h *home) exec(query string, args ...any) {
	h.t.Helper()
	if _, err := h.db.Exec(query, args...); err != nil {
		h.t.Fatal(err)
	}
}

// meal plans a dish so many days after the Wednesday the fixture starts on.
func (h *home) meal(day int, dish string) {
	h.t.Helper()
	date := addDays("2030-03-13", day)
	var taken int
	if err := h.db.QueryRow("SELECT count(*) FROM meal WHERE date = ?", date).Scan(&taken); err != nil {
		h.t.Fatal(err)
	}
	h.exec("INSERT INTO meal (date, slot, dish_id) VALUES (?, ?, ?)", date,
		[]string{SlotBreakfast, SlotMain, SlotOther}[taken], h.ids[dish])
}

func (h *home) command(typ string, args map[string]any) error {
	h.t.Helper()
	raw, err := json.Marshal(args)
	if err != nil {
		h.t.Fatal(err)
	}
	_, err = h.do(alex, typ, string(raw))
	return err
}

func (h *home) run(line string) error {
	h.t.Helper()
	w := strings.Fields(line)
	verb, name, rest := w[0], "", []string{}
	if len(w) > 1 {
		name, rest = w[1], w[2:]
	}
	row := h.rows[name]
	item := map[string]any{"id": h.ids[name]}
	switch verb {
	case "buy":
		return h.command("shop.tick", map[string]any{"row": row.Row, "amount": row.Buy})
	case "tick":
		seen := strings.Join(rest, " ")
		if seen == "" {
			seen = strings.TrimSpace(row.Amount + " " + row.Unit)
		}
		return h.command("shop.tick", map[string]any{"row": row.Row, "amount": seen})
	case "untick", "remove":
		return h.command("shop."+verb, map[string]any{"row": row.Row})
	case "move":
		return h.command("shop.move", map[string]any{"row": row.Row, "list": rest[0]})
	case "add":
		return h.command("shop.add", map[string]any{"name": name, "list": strings.TrimPrefix(rest[0], "-"),
			"amount": strings.Join(rest[1:], " ")})
	case "wait":
		days, err := strconv.Atoi(name)
		if err != nil {
			h.t.Fatal(err)
		}
		h.clock = h.clock.AddDate(0, 0, days)
	case "meal":
		day, err := strconv.Atoi(name)
		if err != nil {
			h.t.Fatal(err)
		}
		h.meal(day, rest[0])
	case "unplan":
		h.exec("DELETE FROM meal WHERE dish_id = ?", h.ids[name])
	case "join":
		h.join()
	case "create": // create Name place count 2 kg, or create Name place level some
		args := map[string]any{"id": "item-" + name, "name": name, "place": rest[0], "kind": rest[1]}
		if rest[1] == KindLevel {
			args["level"] = rest[2]
		} else {
			args["amount"] = json.Number(rest[2])
			args["unit"] = strings.Join(rest[3:], " ")
		}
		h.ids[name] = "item-" + name
		return h.command("kitchen.create", args)
	case "step": // step Name was now
		item["was"], item["now"] = json.Number(rest[0]), json.Number(rest[1])
		return h.command("kitchen.step", item)
	case "set": // set Name field value
		if rest[0] == "amount" {
			item[rest[0]] = json.Number(rest[1])
			if unit, counted := h.units[name]; counted {
				item["wasUnit"] = unit
			}
		} else {
			item[rest[0]] = strings.Join(rest[1:], " ")
		}
		return h.command("kitchen.update", item)
	case "type": // type Name was amount
		item["was"], item["wasUnit"], item["amount"] = json.Number(rest[0]), h.units[name], json.Number(rest[1])
		return h.command("kitchen.update", item)
	case "drop":
		return h.command("kitchen.remove", item)
	case "restore":
		return h.command("kitchen.restore", item)
	case "look":
	default:
		h.t.Fatalf("no such step: %s", line)
	}
	return nil
}

// state writes the list as "x Name 2 kg market", x for ticked, - for not, + for added, and the
// kitchen as "Name place 2 kg".
func (h *home) state() (list, kitchen string) {
	h.t.Helper()
	s := h.see(h.t, context.Background(), alex)
	var rows, items []string
	h.buys = nil
	for _, r := range s.Shop {
		h.rows[r.Name], h.rows[r.Name+"/"+r.Amount] = r, r // the second tells rows of one name apart
		h.buys = append(h.buys, r.Buy)
		mark := "-"
		if r.Ticked {
			mark = "x"
		}
		if r.Added {
			mark += "+"
		}
		rows = append(rows, strings.Join(strings.Fields(strings.Join([]string{mark, r.Name, r.Amount, r.Unit, r.List}, " ")), " "))
	}
	for _, k := range s.Kitchen {
		h.ids[k.Name] = k.ID
		held := ""
		if k.Level != nil {
			held = *k.Level
			delete(h.units, k.Name)
		} else {
			h.units[k.Name] = k.Unit
			held = strings.TrimSpace(fmt.Sprintf("%v %s", *k.Amount, k.Unit))
		}
		items = append(items, k.Name+" "+k.Place+" "+held)
	}
	slices.Sort(items) // the ids of what ticks make are random, and with them the order in one name
	return strings.Join(rows, "; "), strings.Join(items, "; ")
}

type step struct {
	do, list, kitchen string
	refused           Code
	buy               string // where it matters, what each row says to buy
}

func (h *home) steps(steps ...step) {
	h.t.Helper()
	h.state()
	for i, s := range steps {
		err := h.run(s.do)
		if code(err) != s.refused || (err != nil && s.refused == "") {
			h.t.Fatalf("step %d, %s: %v, want refusal %q", i, s.do, err, s.refused)
		}
		if list, kitchen := h.state(); list != s.list || kitchen != s.kitchen {
			h.t.Fatalf("step %d, %s:\nlist    %q\nwant    %q\nkitchen %q\nwant    %q",
				i, s.do, list, s.list, kitchen, s.kitchen)
		}
		if got := strings.Join(h.buys, "; "); s.buy != "" && got != s.buy {
			h.t.Fatalf("step %d, %s: buy %s, want %s", i, s.do, got, s.buy)
		}
	}
}

// Every scenario starts on Wednesday 13 March 2030 with one member unless it says otherwise.
func TestShoppingSequences(t *testing.T) {
	t.Parallel()
	for name, sc := range map[string]struct {
		setup func(h *home)
		steps []step
	}{
		"a counted item is created and removed again": {
			func(h *home) { h.dish("Stew", 0, "Spinach:200 g"); h.meal(1, "Stew") },
			[]step{
				{do: "look", list: "- Spinach 200 g delivery"},
				{do: "tick Spinach", list: "x Spinach 200 g delivery", kitchen: "Spinach pantry 200 g"},
				{do: "tick Spinach", list: "x Spinach 200 g delivery", kitchen: "Spinach pantry 200 g"},
				{do: "untick Spinach", list: "- Spinach 200 g delivery"},
				{do: "untick Spinach", list: "- Spinach 200 g delivery"},
			},
		},
		"a need with no number creates an item by level": {
			func(h *home) { h.dish("Stew", 2, "Salt:to taste"); h.meal(1, "Stew") },
			[]step{
				{do: "look", list: "- Salt to taste delivery"},
				{do: "tick Salt", list: "x Salt to taste delivery", kitchen: "Salt pantry plenty"},
				{do: "untick Salt", list: "- Salt to taste delivery"},
			},
		},
		"a comparable counted item gets the converted amount": {
			func(h *home) { h.dish("Stew", 0, "Flour:500 g"); h.meal(1, "Stew") },
			[]step{
				{do: "create Flour pantry count 0.2 kg", list: "- Flour 300 g delivery", kitchen: "Flour pantry 0.2 kg"},
				{do: "tick Flour", list: "x Flour 300 g delivery", kitchen: "Flour pantry 0.5 kg"},
				{do: "untick Flour", list: "- Flour 300 g delivery", kitchen: "Flour pantry 0.2 kg"},
			},
		},
		"what is bought in another unit is kept beside an empty item": {
			func(h *home) { h.dish("Stew", 0, "Flour:2 packs"); h.meal(1, "Stew") },
			[]step{
				{do: "create Flour pantry count 0 kg", list: "- Flour 2 packs delivery", kitchen: "Flour pantry 0 kg"},
				{do: "tick Flour", list: "x Flour 2 packs delivery", kitchen: "Flour pantry 0 kg; Flour pantry 2 packs"},
				{do: "untick Flour", list: "- Flour 2 packs delivery", kitchen: "Flour pantry 0 kg"},
			},
		},
		"what a person adds to what was bought stays when the tick is undone": {
			func(h *home) { h.dish("Stew", 0, "Flour:2 packs"); h.meal(1, "Stew") },
			[]step{
				{do: "tick Flour", list: "x Flour 2 packs delivery", kitchen: "Flour pantry 2 packs"},
				{do: "step Flour 2 3", list: "x Flour 2 packs delivery", kitchen: "Flour pantry 3 packs"},
				{do: "untick Flour", list: "- Flour 1 packs delivery", kitchen: "Flour pantry 1 packs"},
			},
		},
		"what is bought without a number is kept beside a counted item": {
			func(h *home) { h.dish("Stew", 0, "Salt:to taste"); h.meal(1, "Stew") },
			[]step{
				{do: "create Salt pantry count 0 kg", list: "- Salt to taste delivery", kitchen: "Salt pantry 0 kg"},
				{do: "tick Salt", list: "x Salt to taste delivery", kitchen: "Salt pantry 0 kg; Salt pantry plenty"},
				{do: "untick Salt", list: "- Salt to taste delivery", kitchen: "Salt pantry 0 kg"},
			},
		},
		"an item by level becomes plenty and goes back": {
			func(h *home) { h.dish("Stew", 0, "Rice:300 g"); h.meal(1, "Stew") },
			[]step{
				{do: "create Rice pantry level little", list: "- Rice 300 g delivery", kitchen: "Rice pantry little"},
				{do: "tick Rice", list: "x Rice 300 g delivery", kitchen: "Rice pantry plenty"},
				{do: "untick Rice", list: "- Rice 300 g delivery", kitchen: "Rice pantry little"},
			},
		},
		"a stale tick on an item by level buys what was seen, and the rest is still asked": {
			func(h *home) {
				h.dish("Stew", 0, "Flour:100 g")
				h.dish("Loaf", 0, "Flour:900 g")
				h.meal(1, "Stew")
			},
			[]step{
				{do: "create Flour pantry level none", list: "- Flour 100 g delivery", kitchen: "Flour pantry none"},
				{do: "meal 2 Loaf", list: "- Flour 1 kg delivery", kitchen: "Flour pantry none"},
				{do: "tick Flour 100 g", list: "- Flour 900 g delivery", kitchen: "Flour pantry none"},
				{do: "tick Flour", list: "x Flour 1 kg delivery", kitchen: "Flour pantry plenty"},
				{do: "untick Flour", list: "- Flour 1 kg delivery", kitchen: "Flour pantry none"},
			},
		},
		"a passed day eats what a part tick of an item by level bought, and later needs are still asked": {
			func(h *home) {
				h.dish("Stew", 0, "Flour:300 g")
				h.dish("Loaf", 0, "Flour:900 g")
				h.meal(0, "Stew")
				h.meal(2, "Loaf")
			},
			[]step{
				{do: "create Flour pantry level little", list: "- Flour 1.2 kg delivery", kitchen: "Flour pantry little"},
				{do: "tick Flour 100 g", list: "- Flour 1.1 kg delivery", kitchen: "Flour pantry little"},
				{do: "wait 1", list: "- Flour 900 g delivery", kitchen: "Flour pantry little"},
				{do: "tick Flour", list: "x Flour 1 kg delivery", kitchen: "Flour pantry plenty"},
				{do: "wait 2", kitchen: "Flour pantry plenty"},
				{do: "meal 5 Stew", list: "- Flour 300 g delivery", kitchen: "Flour pantry plenty"},
			},
		},
		"a tick on an item by level covers no more than it bought": {
			func(h *home) { h.dish("Bread", 0, "Flour:1 kg"); h.dish("Stew", 0, "Flour:300 g"); h.meal(1, "Bread") },
			[]step{
				{do: "create Flour pantry level little", list: "- Flour 1 kg delivery", kitchen: "Flour pantry little"},
				{do: "tick Flour", list: "x Flour 1 kg delivery", kitchen: "Flour pantry plenty"},
				{do: "meal 2 Stew", list: "- Flour 300 g delivery", kitchen: "Flour pantry plenty"},
				{do: "tick Flour", list: "x Flour 1.3 kg delivery", kitchen: "Flour pantry plenty"},
				{do: "meal 2 Stew", list: "- Flour 300 g delivery", kitchen: "Flour pantry plenty"},
				{do: "set Flour level plenty", list: "x Flour 1.3 kg delivery", kitchen: "Flour pantry plenty"},
				{do: "untick Flour", kitchen: "Flour pantry plenty"},
			},
		},
		"what a tick on an item by level bought is eaten by the days it was for": {
			func(h *home) { h.dish("Stew", 0, "Flour:300 g"); h.meal(0, "Stew"); h.meal(3, "Stew") },
			[]step{
				{do: "create Flour pantry level little", list: "- Flour 600 g delivery", kitchen: "Flour pantry little"},
				{do: "tick Flour", list: "x Flour 600 g delivery", kitchen: "Flour pantry plenty"},
				{do: "wait 1", list: "x Flour 600 g delivery", kitchen: "Flour pantry plenty"},
				{do: "meal 2 Stew", list: "- Flour 300 g delivery", kitchen: "Flour pantry plenty"},
				{do: "untick Flour", list: "- Flour 600 g delivery", kitchen: "Flour pantry little"},
			},
		},
		"a passed day eats nothing of an item by level that has another name by now": {
			func(h *home) { h.dish("Stew", 0, "Flour:500 g"); h.meal(1, "Stew") },
			[]step{
				{do: "create Flour pantry level little", list: "- Flour 500 g delivery", kitchen: "Flour pantry little"},
				{do: "tick Flour", list: "x Flour 500 g delivery", kitchen: "Flour pantry plenty"},
				{do: "set Flour name Rye", list: "- Flour 500 g delivery", kitchen: "Rye pantry plenty"},
				{do: "create Wheat pantry level little", list: "- Flour 500 g delivery", kitchen: "Rye pantry plenty; Wheat pantry little"},
				{do: "set Wheat name Flour", list: "- Flour 500 g delivery", kitchen: "Flour pantry little; Rye pantry plenty"},
				{do: "tick Flour", list: "x Flour 1 kg delivery", kitchen: "Flour pantry plenty; Rye pantry plenty"},
				{do: "wait 2", kitchen: "Flour pantry plenty; Rye pantry plenty"},
				{do: "meal 4 Stew", list: "- Flour 500 g delivery", kitchen: "Flour pantry plenty; Rye pantry plenty"},
			},
		},
		"undoing a tick on an item by level keeps what a later, closed one bought": {
			func(h *home) {
				h.dish("Soup", 0, "Flour:100 g")
				h.dish("Bread", 0, "Flour:800 g")
				h.dish("Stew", 0, "Flour:500 g")
				h.meal(6, "Soup")
			},
			[]step{
				{do: "create Flour pantry level little", list: "- Flour 100 g delivery", kitchen: "Flour pantry little"},
				{do: "tick Flour", list: "x Flour 100 g delivery", kitchen: "Flour pantry plenty"},
				{do: "unplan Soup", list: "x Flour 100 g delivery", kitchen: "Flour pantry plenty"},
				{do: "meal 1 Bread", list: "- Flour 700 g delivery", buy: "750 g", kitchen: "Flour pantry plenty"},
				{do: "buy Flour", list: "x Flour 850 g delivery", kitchen: "Flour pantry plenty"},
				{do: "unplan Bread", list: "x Flour 850 g delivery", kitchen: "Flour pantry plenty"},
				{do: "wait 3", list: "x Flour 100 g delivery", kitchen: "Flour pantry plenty"},
				{do: "untick Flour", kitchen: "Flour pantry plenty"},
				{do: "meal 5 Stew", kitchen: "Flour pantry plenty"},
				{do: "meal 5 Stew", list: "- Flour 250 g delivery", kitchen: "Flour pantry plenty"},
			},
		},
		"a part tick on an item by level leaves only the rest to ask": {
			func(h *home) {
				h.dish("Bread", 0, "Flour:800 g")
				h.dish("Stew", 0, "Flour:500 g")
				h.meal(1, "Bread")
			},
			[]step{
				{do: "create Flour pantry level little", list: "- Flour 800 g delivery", kitchen: "Flour pantry little"},
				{do: "buy Flour", list: "x Flour 1 kg delivery", kitchen: "Flour pantry plenty"},
				{do: "meal 2 Stew", list: "- Flour 300 g delivery", buy: "500 g", kitchen: "Flour pantry plenty"},
				{do: "tick Flour 250 g", list: "- Flour 50 g delivery", buy: "50 g", kitchen: "Flour pantry plenty"},
				{do: "untick Flour", list: "- Flour 1.3 kg delivery", kitchen: "Flour pantry little"},
			},
		},
		"undoing the tick that made an item by level plenty keeps the part an earlier one bought": {
			func(h *home) { h.dish("Stew", 0, "Flour:500 g"); h.meal(1, "Stew") },
			[]step{
				{do: "create Flour pantry level little", list: "- Flour 500 g delivery", kitchen: "Flour pantry little"},
				{do: "tick Flour 200 g", list: "- Flour 300 g delivery", kitchen: "Flour pantry little"},
				{do: "unplan Stew", list: "x Flour 200 g delivery", kitchen: "Flour pantry little"},
				{do: "meal 6 Stew", list: "- Flour 300 g delivery", kitchen: "Flour pantry little"},
				{do: "wait 3", list: "- Flour 300 g delivery", kitchen: "Flour pantry little"},
				{do: "tick Flour", list: "x Flour 300 g delivery", kitchen: "Flour pantry plenty"},
				{do: "untick Flour", list: "- Flour 300 g delivery", kitchen: "Flour pantry little"},
			},
		},
		"what was ticked counts together with what a person counts, and a day eats the counted first": {
			func(h *home) {
				h.dish("Stew", 0, "Flour:500 g")
				h.dish("Bread", 0, "Flour:800 g")
				h.meal(0, "Stew")
				h.meal(1, "Stew")
			},
			[]step{
				{do: "create Flour pantry level little", list: "- Flour 1 kg delivery", kitchen: "Flour pantry little"},
				{do: "create Wheat fridge count 200 g", list: "- Flour 1 kg delivery", kitchen: "Flour pantry little; Wheat fridge 200 g"},
				{do: "set Wheat name Flour", list: "- Flour 800 g delivery", kitchen: "Flour fridge 200 g; Flour pantry little"},
				{do: "drop Wheat", list: "- Flour 1 kg delivery", kitchen: "Flour pantry little"},
				{do: "tick Flour", list: "x Flour 1 kg delivery", kitchen: "Flour pantry plenty"},
				{do: "restore Wheat", list: "x Flour 1 kg delivery", kitchen: "Flour fridge 200 g; Flour pantry plenty"},
				{do: "wait 1", list: "x Flour 1 kg delivery", kitchen: "Flour fridge 0 g; Flour pantry plenty"},
				{do: "meal 4 Bread", list: "- Flour 600 g delivery", kitchen: "Flour fridge 0 g; Flour pantry plenty"},
			},
		},
		"a typed amount is what there is, whatever was ticked before, and undoing the tick leaves it": {
			func(h *home) { h.dish("Stew", 0, "Flour:500 g"); h.meal(1, "Stew") },
			[]step{
				{do: "create Wheat pantry level little", list: "- Flour 500 g delivery", kitchen: "Wheat pantry little"},
				{do: "set Wheat name Flour", list: "- Flour 500 g delivery", kitchen: "Flour pantry little"},
				{do: "tick Flour", list: "x Flour 500 g delivery", kitchen: "Flour pantry plenty"},
				{do: "create Flour pantry count 500 g", list: "x Flour 500 g delivery", kitchen: "Flour pantry 500 g; Flour pantry little"},
				{do: "meal 2 Stew", list: "- Flour 500 g delivery", kitchen: "Flour pantry 500 g; Flour pantry little"},
				{do: "untick Flour", list: "- Flour 500 g delivery", kitchen: "Flour pantry 500 g; Flour pantry little"},
			},
		},
		"typing over a counted amount clears what was ticked beside it, and a step does not": {
			func(h *home) { h.dish("Bread", 0, "Flour:1 kg"); h.meal(1, "Bread") },
			[]step{
				{do: "create Wheat pantry count 200 g", list: "- Flour 1 kg delivery", kitchen: "Wheat pantry 200 g"},
				{do: "set Wheat name Flour", list: "- Flour 800 g delivery", kitchen: "Flour pantry 200 g"},
				{do: "drop Wheat", list: "- Flour 1 kg delivery"},
				{do: "create Flour pantry level little", list: "- Flour 1 kg delivery", kitchen: "Flour pantry little"},
				{do: "tick Flour", list: "x Flour 1 kg delivery", kitchen: "Flour pantry plenty"},
				{do: "restore Wheat", list: "x Flour 1 kg delivery", kitchen: "Flour pantry 200 g; Flour pantry plenty"},
				{do: "step Wheat 200 100", list: "x Flour 1 kg delivery", kitchen: "Flour pantry 100 g; Flour pantry plenty"},
				{do: "type Wheat 100 100", list: "- Flour 900 g delivery", kitchen: "Flour pantry 100 g; Flour pantry little"},
			},
		},
		"a typed amount clears what was ticked on an item by level that is removed at the time": {
			func(h *home) { h.dish("Bread", 0, "Flour:1 kg"); h.meal(1, "Bread") },
			[]step{
				{do: "create Wheat pantry level little", list: "- Flour 1 kg delivery", kitchen: "Wheat pantry little"},
				{do: "set Wheat name Flour", list: "- Flour 1 kg delivery", kitchen: "Flour pantry little"},
				{do: "tick Flour", list: "x Flour 1 kg delivery", kitchen: "Flour pantry plenty"},
				{do: "drop Wheat", list: "- Flour 1 kg delivery"},
				{do: "create Flour pantry count 200 g", list: "- Flour 800 g delivery", kitchen: "Flour pantry 200 g"},
				{do: "restore Wheat", list: "- Flour 800 g delivery", kitchen: "Flour pantry 200 g; Flour pantry little"},
			},
		},
		"counted food given the name of what was ticked counts as typed": {
			func(h *home) { h.dish("Bread", 0, "Flour:1 kg"); h.meal(1, "Bread") },
			[]step{
				{do: "create Flour pantry level little", list: "- Flour 1 kg delivery", kitchen: "Flour pantry little"},
				{do: "tick Flour", list: "x Flour 1 kg delivery", kitchen: "Flour pantry plenty"},
				{do: "create Wheat pantry count 200 g", list: "x Flour 1 kg delivery", kitchen: "Flour pantry plenty; Wheat pantry 200 g"},
				{do: "set Wheat name Flour", list: "- Flour 800 g delivery", kitchen: "Flour pantry 200 g; Flour pantry little"},
			},
		},
		"food typed while what was ticked had another name is not counted twice once it is named back": {
			func(h *home) { h.dish("Stew", 0, "Flour:500 g"); h.meal(1, "Stew"); h.meal(2, "Stew") },
			[]step{
				{do: "create Wheat pantry level little", list: "- Flour 1 kg delivery", kitchen: "Wheat pantry little"},
				{do: "set Wheat name Flour", list: "- Flour 1 kg delivery", kitchen: "Flour pantry little"},
				{do: "tick Flour 500 g", list: "- Flour 500 g delivery", kitchen: "Flour pantry little"},
				{do: "set Wheat name Rye", list: "- Flour 1 kg delivery", kitchen: "Rye pantry little"},
				{do: "create Flour pantry count 500 g", list: "- Flour 500 g delivery", kitchen: "Flour pantry 500 g; Rye pantry little"},
				{do: "set Wheat name Flour", list: "- Flour 500 g delivery", kitchen: "Flour pantry 500 g; Flour pantry little"},
			},
		},
		"a day eats its needs once from two items by level of one name": {
			func(h *home) { h.dish("Stew", 0, "Flour:500 g"); h.meal(1, "Stew") },
			[]step{
				{do: "create Wheat pantry level little", list: "- Flour 500 g delivery", kitchen: "Wheat pantry little"},
				{do: "set Wheat name Flour", list: "- Flour 500 g delivery", kitchen: "Flour pantry little"},
				{do: "tick Flour", list: "x Flour 500 g delivery", kitchen: "Flour pantry plenty"},
				{do: "drop Flour", list: "- Flour 500 g delivery"},
				{do: "create Flour pantry level little", list: "- Flour 500 g delivery", kitchen: "Flour pantry little"},
				{do: "tick Flour", list: "x Flour 1 kg delivery", kitchen: "Flour pantry plenty"},
				{do: "restore Wheat", list: "x Flour 1 kg delivery", kitchen: "Flour pantry plenty; Flour pantry plenty"},
				{do: "wait 2", kitchen: "Flour pantry plenty; Flour pantry plenty"},
				{do: "meal 4 Stew", kitchen: "Flour pantry plenty; Flour pantry plenty"},
				{do: "meal 5 Stew", list: "- Flour 500 g delivery", kitchen: "Flour pantry plenty; Flour pantry plenty"},
			},
		},
		"undoing a tick on an item by level after some was eaten asks for no more than is needed": {
			func(h *home) {
				h.dish("Soup", 0, "Flour:100 g")
				h.dish("Stew", 0, "Flour:300 g")
				h.meal(0, "Soup")
			},
			[]step{
				{do: "create Flour pantry level little", list: "- Flour 100 g delivery", kitchen: "Flour pantry little"},
				{do: "tick Flour", list: "x Flour 100 g delivery", kitchen: "Flour pantry plenty"},
				{do: "wait 1", kitchen: "Flour pantry plenty"},
				{do: "meal 2 Stew", list: "- Flour 300 g delivery", kitchen: "Flour pantry plenty"},
				{do: "meal 4 Stew", list: "- Flour 600 g delivery", kitchen: "Flour pantry plenty"},
				{do: "tick Flour", list: "x Flour 600 g delivery", kitchen: "Flour pantry plenty"},
				{do: "wait 2", list: "x Flour 600 g delivery", kitchen: "Flour pantry plenty"},
				{do: "untick Flour", list: "- Flour 300 g delivery", kitchen: "Flour pantry plenty"},
			},
		},
		"what was bought of an addition alone is off the list the next day, whatever else the row is for": {
			func(h *home) { h.dish("Stew", 0, "Flour:200 g"); h.meal(3, "Stew") },
			[]step{
				{do: "create Flour pantry count 500 g", kitchen: "Flour pantry 500 g"},
				{do: "add Flour delivery 100 g", list: "-+ Flour 100 g delivery", kitchen: "Flour pantry 500 g"},
				{do: "tick Flour", list: "x+ Flour 100 g delivery", kitchen: "Flour pantry 600 g"},
				{do: "wait 1", kitchen: "Flour pantry 600 g"},
			},
		},
		"a second phone buys nothing more, and a stale amount buys only what was seen": {
			func(h *home) { h.dish("Stew", 0, "Eggs:2"); h.meal(1, "Stew") },
			[]step{
				{do: "meal 2 Stew", list: "- Eggs 4 delivery"},
				{do: "tick Eggs 2", list: "- Eggs 2 delivery", kitchen: "Eggs pantry 2"},
				{do: "tick Eggs 4", list: "x Eggs 4 delivery", kitchen: "Eggs pantry 4"},
				{do: "tick Eggs 4", list: "x Eggs 4 delivery", kitchen: "Eggs pantry 4"},
				{do: "untick Eggs", list: "- Eggs 4 delivery"},
			},
		},
		"a plan that grows after a tick shows the difference": {
			func(h *home) { h.dish("Stew", 0, "Spinach:200 g"); h.meal(1, "Stew") },
			[]step{
				{do: "tick Spinach", list: "x Spinach 200 g delivery", kitchen: "Spinach pantry 200 g"},
				{do: "meal 3 Stew", list: "- Spinach 200 g delivery", kitchen: "Spinach pantry 200 g"},
				{do: "tick Spinach", list: "x Spinach 400 g delivery", kitchen: "Spinach pantry 400 g"},
				{do: "untick Spinach", list: "- Spinach 400 g delivery"},
			},
		},
		"a ticked row stays when the plan drops it": {
			func(h *home) { h.dish("Stew", 0, "Spinach:200 g"); h.meal(1, "Stew") },
			[]step{
				{do: "tick Spinach", list: "x Spinach 200 g delivery", kitchen: "Spinach pantry 200 g"},
				{do: "unplan Stew", list: "x Spinach 200 g delivery", kitchen: "Spinach pantry 200 g"},
				{do: "remove Spinach", list: "x Spinach 200 g delivery", kitchen: "Spinach pantry 200 g", refused: NotRemovable},
				{do: "untick Spinach"},
			},
		},
		"a late tick for a day gone does nothing": {
			func(h *home) { h.dish("Stew", 0, "Spinach:200 g"); h.meal(0, "Stew") },
			[]step{
				{do: "wait 1"},
				{do: "tick Spinach"},
				{do: "untick Spinach"},
			},
		},
		"a late tick buys what Saturday still needs": {
			func(h *home) { h.dish("Stew", 0, "Spinach:200 g"); h.meal(0, "Stew"); h.meal(3, "Stew") },
			[]step{
				{do: "look", list: "- Spinach 400 g delivery"},
				{do: "wait 1", list: "- Spinach 200 g delivery"},
				{do: "tick Spinach 400 g", list: "x Spinach 250 g delivery", kitchen: "Spinach pantry 250 g"},
			},
		},
		"a changed item is left as far as it makes sense": {
			func(h *home) { h.dish("Stew", 0, "Flour:500 g"); h.meal(1, "Stew") },
			[]step{
				{do: "create Flour pantry count 100 g", list: "- Flour 400 g delivery", kitchen: "Flour pantry 100 g"},
				{do: "tick Flour", list: "x Flour 400 g delivery", kitchen: "Flour pantry 500 g"},
				{do: "set Flour kind level", list: "x Flour 400 g delivery", kitchen: "Flour pantry some"},
				{do: "untick Flour", kitchen: "Flour pantry some"},
			},
		},
		"a unit of another family keeps the number and unticking leaves it": {
			func(h *home) { h.dish("Stew", 0, "Flour:500 g"); h.meal(1, "Stew") },
			[]step{
				{do: "tick Flour", list: "x Flour 500 g delivery", kitchen: "Flour pantry 500 g"},
				{do: "set Flour unit packs", list: "x Flour 500 g delivery", kitchen: "Flour pantry 500 packs"},
				{do: "untick Flour", kitchen: "Flour pantry 500 packs"},
			},
		},
		"less left than was bought stops at nothing": {
			func(h *home) { h.dish("Stew", 0, "Flour:500 g"); h.meal(1, "Stew") },
			[]step{
				{do: "create Flour pantry count 100 g", list: "- Flour 400 g delivery", kitchen: "Flour pantry 100 g"},
				{do: "tick Flour", list: "x Flour 400 g delivery", kitchen: "Flour pantry 500 g"},
				{do: "step Flour 500 200", list: "- Flour 300 g delivery", kitchen: "Flour pantry 200 g"},
				{do: "untick Flour", list: "- Flour 500 g delivery", kitchen: "Flour pantry 0 g"},
			},
		},
		"a removed item that comes back holds nothing of an undone tick": {
			func(h *home) { h.dish("Stew", 0, "Spinach:200 g"); h.meal(1, "Stew") },
			[]step{
				{do: "tick Spinach", list: "x Spinach 200 g delivery", kitchen: "Spinach pantry 200 g"},
				{do: "drop Spinach", list: "- Spinach 200 g delivery"},
				{do: "untick Spinach", list: "- Spinach 200 g delivery"},
				{do: "restore Spinach", list: "- Spinach 200 g delivery", kitchen: "Spinach pantry 0 g"},
			},
		},
		"a tick cannot be undone once its day has passed": {
			func(h *home) { h.dish("Stew", 0, "Spinach:200 g"); h.meal(0, "Stew") },
			[]step{
				{do: "tick Spinach", list: "x Spinach 200 g delivery", kitchen: "Spinach pantry 200 g"},
				{do: "wait 1", kitchen: "Spinach pantry 0 g"},
				{do: "untick Spinach", kitchen: "Spinach pantry 0 g", refused: TooLate},
			},
		},
		"unticking after the first of two days takes back all that was bought": {
			func(h *home) { h.dish("Stew", 0, "Spinach:200 g"); h.meal(0, "Stew"); h.meal(3, "Stew") },
			[]step{
				{do: "create Spinach fridge count 100 g", list: "- Spinach 300 g market", kitchen: "Spinach fridge 100 g"},
				{do: "tick Spinach", list: "x Spinach 300 g market", kitchen: "Spinach fridge 400 g"},
				{do: "wait 1", list: "x Spinach 300 g market", kitchen: "Spinach fridge 200 g"},
				{do: "untick Spinach", list: "- Spinach 200 g topup", kitchen: "Spinach fridge 0 g"},
			},
		},
		"an added item that is also needed is one row with both": {
			func(h *home) { h.dish("Stew", 0, "Milk:500 ml"); h.meal(1, "Stew") },
			[]step{
				{do: "add Milk - 1 l", list: "-+ Milk 1.5 l delivery"},
				{do: "tick Milk", list: "x+ Milk 1.5 l delivery", kitchen: "Milk pantry 1500 ml"},
				{do: "untick Milk", list: "-+ Milk 1.5 l delivery"},
				{do: "tick Milk", list: "x+ Milk 1.5 l delivery", kitchen: "Milk pantry 1500 ml"},
				{do: "remove Milk", list: "x Milk 1.5 l delivery", kitchen: "Milk pantry 1500 ml"},
				{do: "untick Milk", list: "- Milk 500 ml delivery"},
				{do: "remove Milk", list: "- Milk 500 ml delivery", refused: NotRemovable},
			},
		},
		"an added item is bought, and leaves the list the next day": {
			func(*home) {},
			[]step{
				{do: "add Coffee delivery 1 pack", list: "-+ Coffee 1 pack delivery"},
				{do: "tick Coffee", list: "x+ Coffee 1 pack delivery", kitchen: "Coffee pantry 1 pack"},
				{do: "wait 1", kitchen: "Coffee pantry 1 pack"},
				{do: "drop Coffee"},
				{do: "untick Coffee", refused: TooLate},
			},
		},
		"adding more of what was just bought asks for the new amount only": {
			func(*home) {},
			[]step{
				{do: "add Milk market 2 l", list: "-+ Milk 2 l market"},
				{do: "tick Milk", list: "x+ Milk 2 l market", kitchen: "Milk fridge 2 l"},
				{do: "add Milk market 1 l", list: "-+ Milk 1 l market", kitchen: "Milk fridge 2 l"},
				{do: "untick Milk", list: "-+ Milk 3 l market"},
				{do: "add Milk market 1 l", list: "-+ Milk 1 l market"},
				{do: "remove Milk"},
				{do: "remove Milk"},
			},
		},
		"a part bought addition keeps the rest after its day": {
			func(*home) {},
			[]step{
				{do: "add Milk market 2 l", list: "-+ Milk 2 l market"},
				{do: "tick Milk 500 ml", list: "-+ Milk 1.5 l market", kitchen: "Milk fridge 0.5 l"},
				{do: "wait 1", list: "-+ Milk 1.5 l market", kitchen: "Milk fridge 0.5 l"},
			},
		},
		"an addition with no amount added again after buying asks again": {
			func(*home) {},
			[]step{
				{do: "add Bread delivery", list: "-+ Bread delivery"},
				{do: "tick Bread", list: "x+ Bread delivery", kitchen: "Bread pantry plenty"},
				{do: "add Bread delivery", list: "-+ Bread delivery", kitchen: "Bread pantry plenty"},
				{do: "tick Bread", list: "x+ Bread delivery", kitchen: "Bread pantry plenty"},
				{do: "untick Bread", list: "-+ Bread delivery"},
			},
		},
		"an added item the kitchen holds in another unit is kept beside it": {
			func(*home) {},
			[]step{
				{do: "create Eggs fridge count 3", kitchen: "Eggs fridge 3"},
				{do: "add Eggs market 2 boxes", list: "-+ Eggs 2 boxes market", kitchen: "Eggs fridge 3"},
				{do: "tick Eggs", list: "x+ Eggs 2 boxes market", kitchen: "Eggs fridge 2 boxes; Eggs fridge 3"},
				{do: "untick Eggs", list: "-+ Eggs 2 boxes market", kitchen: "Eggs fridge 3"},
			},
		},
		"two ticks on one item are undone in any order": {
			func(*home) {},
			[]step{
				{do: "add Bread delivery", list: "-+ Bread delivery"},
				{do: "tick Bread", list: "x+ Bread delivery", kitchen: "Bread pantry plenty"},
				{do: "add Buns delivery 2", list: "x+ Bread delivery; -+ Buns 2 delivery", kitchen: "Bread pantry plenty"},
				{do: "set Bread name Buns", list: "x+ Bread delivery; -+ Buns 2 delivery", kitchen: "Buns pantry plenty"},
				{do: "tick Buns", list: "x+ Bread delivery; x+ Buns 2 delivery", kitchen: "Buns pantry plenty"},
				{do: "untick Bread", list: "-+ Bread delivery; x+ Buns 2 delivery", kitchen: "Buns pantry plenty"},
				{do: "untick Buns", list: "-+ Bread delivery; -+ Buns 2 delivery", kitchen: "Buns pantry none"},
			},
		},
		"packs and tubs are two rows, pack and packs one": {
			func(h *home) {
				h.dish("Stew", 0, "Curd:1 pack", "Curd:2 tubs")
				h.dish("Cake", 0, "Curd:2 packs")
				h.meal(1, "Stew")
				h.meal(2, "Cake")
			},
			[]step{{do: "look", list: "- Curd 3 pack delivery; - Curd 2 tubs delivery"}},
		},
		"the same ingredient across meals adds up, next week included": {
			func(h *home) {
				h.dish("Stew", 0, "Onion:2", "  onion :1", "Carrot:1")
				h.meal(1, "Stew")
				h.meal(12, "Stew")
			},
			[]step{{do: "look", list: "- Carrot 2 delivery; - Onion 6 delivery"}},
		},
		"one, two and three members scale a dish of four portions": {
			func(h *home) { h.dish("Stew", 4, "Beef:1 kg"); h.meal(1, "Stew") },
			[]step{
				{do: "look", list: "- Beef 250 g delivery"},
				{do: "join", list: "- Beef 500 g delivery"},
				{do: "join", list: "- Beef 750 g delivery"},
			},
		},
		"with no portions the amount is as written": {
			func(h *home) { h.join(); h.join(); h.dish("Stew", 0, "Beef:1 kg"); h.meal(1, "Stew") },
			[]step{{do: "look", list: "- Beef 1 kg delivery"}},
		},
		"three thirds of a dish add up to the whole, and stay bought as they are eaten": {
			func(h *home) {
				h.dish("Stew", 3, "Rice:200 g")
				h.meal(0, "Stew")
				h.meal(1, "Stew")
				h.meal(2, "Stew")
			},
			[]step{
				{do: "look", list: "- Rice 200 g delivery"},
				{do: "tick Rice", list: "x Rice 200 g delivery", kitchen: "Rice pantry 200 g"},
				{do: "wait 1", list: "x Rice 200 g delivery", kitchen: "Rice pantry 133.333 g"},
				{do: "wait 1", list: "x Rice 200 g delivery", kitchen: "Rice pantry 66.666 g"},
				{do: "wait 1", kitchen: "Rice pantry 0 g"},
			},
		},
		"a trace that is needed is never rounded away": {
			func(h *home) { h.dish("Stew", 4, "Saffron:0.001 g"); h.meal(1, "Stew") },
			[]step{{do: "look", list: "- Saffron 0.01 g delivery"}},
		},
		"a moved row is remembered for next time": {
			func(h *home) { h.dish("Stew", 0, "Spinach:200 g"); h.meal(0, "Stew") },
			[]step{
				{do: "move Spinach topup", list: "- Spinach 200 g topup"},
				{do: "tick Spinach", list: "x Spinach 200 g topup", kitchen: "Spinach fridge 200 g"},
				{do: "move Spinach market", list: "x Spinach 200 g market", kitchen: "Spinach fridge 200 g"},
				{do: "wait 1", kitchen: "Spinach fridge 0 g"},
				{do: "meal 8 Stew", list: "- Spinach 200 g market", kitchen: "Spinach fridge 0 g"},
			},
		},
		"the fridge goes to the market early in the week and to the top-up later": {
			func(h *home) {
				h.dish("Stew", 0, "Kefir:1 l")
				h.dish("Cake", 0, "Cream:1 l")
				h.meal(1, "Stew") // Thursday
				h.meal(6, "Cake") // Tuesday
			},
			[]step{
				{do: "create Kefir fridge count 0 l", list: "- Cream 1 l delivery; - Kefir 1 l topup", kitchen: "Kefir fridge 0 l"},
				{do: "create Cream fridge count 0 l", list: "- Cream 1 l market; - Kefir 1 l topup", kitchen: "Cream fridge 0 l; Kefir fridge 0 l"},
			},
		},
		"anything in another unit covers a need": {
			func(h *home) { h.dish("Stew", 0, "Milk:200 ml", "Salt:5 g", "Oil:a drop"); h.meal(1, "Stew") },
			[]step{
				{do: "create Milk fridge count 1 packs", list: "- Oil a drop delivery; - Salt 5 g delivery", kitchen: "Milk fridge 1 packs"},
				{do: "create Salt pantry level some", list: "- Oil a drop delivery", kitchen: "Milk fridge 1 packs; Salt pantry some"},
				{do: "create Oil pantry level little", list: "- Oil a drop delivery", kitchen: "Milk fridge 1 packs; Oil pantry little; Salt pantry some"},
				{do: "set Oil level some", kitchen: "Milk fridge 1 packs; Oil pantry some; Salt pantry some"},
			},
		},
		"a unit of one letter keeps a row of its own": {
			func(h *home) {
				h.dish("Stew", 0, "Eggs:6 S")
				h.dish("Cake", 0, "Eggs:some")
				h.meal(1, "Stew")
				h.meal(2, "Cake")
			},
			[]step{{do: "look", list: "- Eggs some delivery; - Eggs 6 S delivery"}},
		},
		"thirds of a portion add up to a whole number however many there are": {
			func(h *home) {
				h.dish("Stew", 3, "Clove:1 clove")
				h.dish("Soup", 0, "Onion:1/3")
				for day := range 9 {
					h.meal(day, "Stew")
				}
				for day := range 12 {
					h.meal(day, "Soup")
					h.meal(day, "Soup")
				}
			},
			[]step{{do: "look", list: "- Clove 3 clove delivery; - Onion 8 delivery"}},
		},
		"what is eaten day by day takes no more than the list asked for": {
			func(h *home) {
				h.dish("Stew", 3, "Onion:1")
				for day := range 9 {
					h.meal(day, "Stew")
					h.meal(day, "Stew")
				}
			},
			[]step{
				{do: "tick Onion", list: "x Onion 6 delivery", kitchen: "Onion pantry 6"},
				{do: "wait 1", list: "x Onion 6 delivery", kitchen: "Onion pantry 5.333"},
				{do: "wait 1", list: "x Onion 6 delivery", kitchen: "Onion pantry 4.666"},
				{do: "wait 1", list: "x Onion 6 delivery", kitchen: "Onion pantry 4"},
				{do: "wait 1", list: "x Onion 6 delivery", kitchen: "Onion pantry 3.333"},
				{do: "wait 1", list: "x Onion 6 delivery", kitchen: "Onion pantry 2.666"},
				{do: "wait 1", list: "x Onion 6 delivery", kitchen: "Onion pantry 2"},
				{do: "wait 1", list: "x Onion 6 delivery", kitchen: "Onion pantry 1.333"},
				{do: "wait 1", list: "x Onion 6 delivery", kitchen: "Onion pantry 0.666"},
				{do: "wait 1", kitchen: "Onion pantry 0"},
			},
		},
		"eating what was bought leaves no trace that hides a later need": {
			func(h *home) {
				h.dish("Stew", 3, "Garlic:1 clove")
				h.dish("Soup", 0, "Garlic:2 tbsp")
				h.meal(0, "Stew")
				h.meal(1, "Stew")
			},
			[]step{
				{do: "tick Garlic", list: "x Garlic 0.67 clove delivery", kitchen: "Garlic pantry 0.67 clove"},
				{do: "wait 2", kitchen: "Garlic pantry 0 clove"},
				{do: "meal 3 Soup", list: "- Garlic 2 tbsp delivery", kitchen: "Garlic pantry 0 clove"},
			},
		},
		"under a hundredth at home is nothing": {
			func(h *home) {
				h.dish("Stew", 0, "Oil:a drop", "Salt:5 g", "Milk:2 packs", "Rice:0.01 g")
				h.meal(1, "Stew")
				h.exec(`INSERT INTO kitchen (id, name, place, kind, amount, unit) VALUES
					('o', 'Oil', 'pantry', 'count', 9, 'l'), ('s', 'Salt', 'pantry', 'count', 9, 'packs'),
					('m', 'Milk', 'pantry', 'count', 9, 'l'), ('r', 'Rice', 'pantry', 'count', 2, 'g')`)
			},
			[]step{
				{
					do:      "look",
					list:    "- Milk 2 packs delivery; - Oil a drop delivery; - Rice 0.01 g delivery; - Salt 5 g delivery",
					kitchen: "Milk pantry 9e-06 l; Oil pantry 9e-06 l; Rice pantry 0.002 g; Salt pantry 0.009 packs",
				},
				{
					do:      "tick Milk",
					list:    "x Milk 2 packs delivery; - Oil a drop delivery; - Rice 0.01 g delivery; - Salt 5 g delivery",
					kitchen: "Milk pantry 2 packs; Milk pantry 9e-06 l; Oil pantry 9e-06 l; Rice pantry 0.002 g; Salt pantry 0.009 packs",
				},
			},
		},
		"exactly a hundredth at home counts": {
			func(h *home) {
				h.dish("Stew", 0, "Salt:5 g")
				h.meal(1, "Stew")
				h.exec("INSERT INTO kitchen (id, name, place, kind, amount, unit) VALUES ('s', 'Salt', 'pantry', 'count', 10, 'packs')")
			},
			[]step{{do: "look", kitchen: "Salt pantry 0.01 packs"}},
		},
		"an item a person has changed stays when its tick is undone": {
			func(h *home) { h.dish("Stew", 0, "Rice:200 g"); h.meal(1, "Stew") },
			[]step{
				{do: "tick Rice", list: "x Rice 200 g delivery", kitchen: "Rice pantry 200 g"},
				{do: "step Rice 0 0.002", list: "x Rice 200 g delivery", kitchen: "Rice pantry 200.002 g"},
				{do: "untick Rice", list: "- Rice 200 g delivery", kitchen: "Rice pantry 0.002 g"},
			},
		},
		"one row's purchase does not hide another's need": {
			func(h *home) {
				h.dish("Bread", 0, "Flour:500 g")
				h.dish("Cake", 0, "Flour:2 scoops")
				h.meal(0, "Bread")
			},
			[]step{
				{do: "tick Flour", list: "x Flour 500 g delivery", kitchen: "Flour pantry 500 g"},
				{do: "meal 3 Cake", list: "x Flour 500 g delivery; - Flour 2 scoops delivery", kitchen: "Flour pantry 500 g"},
				{do: "wait 1", list: "- Flour 2 scoops delivery", kitchen: "Flour pantry 0 g"},
			},
		},
		"what is left over the needs it compares with covers the others": {
			func(h *home) {
				h.dish("Bread", 0, "Flour:500 g")
				h.dish("Cake", 0, "Flour:2 scoops")
				h.meal(1, "Bread")
				h.meal(3, "Cake")
			},
			[]step{
				{do: "create Flour pantry count 500 g", list: "- Flour 2 scoops delivery", kitchen: "Flour pantry 500 g"},
				{do: "step Flour 500 600", kitchen: "Flour pantry 600 g"},
			},
		},
		"a need with no number is bought though what is held is all spoken for": {
			func(h *home) {
				h.dish("Bread", 0, "Flour:500 g")
				h.dish("Sauce", 0, "Flour:some")
				h.meal(1, "Bread")
				h.meal(2, "Sauce")
				h.exec("INSERT INTO kitchen (id, name, place, kind, amount, unit) VALUES ('0', 'Flour', 'pantry', 'count', 500000, 'g')")
			},
			[]step{
				{do: "look", list: "- Flour some delivery", kitchen: "Flour pantry 500 g"},
				{do: "tick Flour", list: "x Flour some delivery", kitchen: "Flour pantry 500 g; Flour pantry plenty"},
			},
		},
		"an empty item that another need compares with is not taken for a need with no number": {
			func(h *home) {
				h.dish("Stew", 0, "Eggs:2")
				h.dish("Sauce", 0, "Eggs:some")
				h.meal(1, "Stew")
				h.meal(2, "Sauce")
			},
			[]step{
				{do: "create Eggs fridge count 0", list: "- Eggs some topup; - Eggs 2 topup", kitchen: "Eggs fridge 0"},
				{do: "tick Eggs/some", list: "x Eggs some topup; - Eggs 2 topup", kitchen: "Eggs fridge 0; Eggs fridge plenty"},
			},
		},
		"what was bought for a meal since unplanned is no part of what is added": {
			func(h *home) { h.dish("Stew", 0, "Flour:500 g"); h.meal(1, "Stew") },
			[]step{
				{do: "tick Flour", list: "x Flour 500 g delivery", kitchen: "Flour pantry 500 g"},
				{do: "unplan Stew", list: "x Flour 500 g delivery", kitchen: "Flour pantry 500 g"},
				{do: "add Flour delivery 300 g", list: "-+ Flour 300 g delivery", kitchen: "Flour pantry 500 g"},
				{do: "untick Flour", list: "-+ Flour 300 g delivery"},
			},
		},
		"the close of a purchase for an unplanned meal leaves what was added after": {
			func(h *home) { h.dish("Stew", 0, "Flour:500 g"); h.meal(1, "Stew") },
			[]step{
				{do: "tick Flour", list: "x Flour 500 g delivery", kitchen: "Flour pantry 500 g"},
				{do: "unplan Stew", list: "x Flour 500 g delivery", kitchen: "Flour pantry 500 g"},
				{do: "add Flour delivery 300 g", list: "-+ Flour 300 g delivery", kitchen: "Flour pantry 500 g"},
				{do: "wait 3", list: "-+ Flour 300 g delivery", kitchen: "Flour pantry 500 g"},
			},
		},
		"what was bought for the plan is no part of what was added": {
			func(h *home) { h.dish("Stew", 0, "Flour:500 g"); h.meal(1, "Stew") },
			[]step{
				{do: "add Flour delivery 300 g", list: "-+ Flour 800 g delivery"},
				{do: "tick Flour", list: "x+ Flour 800 g delivery", kitchen: "Flour pantry 800 g"},
				{do: "unplan Stew", list: "x+ Flour 800 g delivery", kitchen: "Flour pantry 800 g"},
				{do: "add Flour delivery 200 g", list: "-+ Flour 200 g delivery", kitchen: "Flour pantry 800 g"},
				{do: "untick Flour", list: "-+ Flour 500 g delivery"},
			},
		},
		"removing what was added after an unplanned meal leaves what was bought": {
			func(h *home) { h.dish("Stew", 0, "Flour:500 g"); h.meal(1, "Stew") },
			[]step{
				{do: "tick Flour", list: "x Flour 500 g delivery", kitchen: "Flour pantry 500 g"},
				{do: "unplan Stew", list: "x Flour 500 g delivery", kitchen: "Flour pantry 500 g"},
				{do: "add Flour delivery 300 g", list: "-+ Flour 300 g delivery", kitchen: "Flour pantry 500 g"},
				{do: "remove Flour", list: "x Flour 500 g delivery", kitchen: "Flour pantry 500 g"},
			},
		},
		"a need that only shrank keeps its share of what was bought": {
			func(h *home) {
				h.dish("Stew", 0, "Flour:500 g")
				h.dish("Soup", 0, "Flour:500 g")
				h.meal(1, "Stew")
				h.meal(2, "Soup")
			},
			[]step{
				{do: "tick Flour", list: "x Flour 1 kg delivery", kitchen: "Flour pantry 1000 g"},
				{do: "unplan Soup", list: "x Flour 1 kg delivery", kitchen: "Flour pantry 1000 g"},
				{do: "add Flour delivery 300 g", list: "-+ Flour 300 g delivery", kitchen: "Flour pantry 1000 g"},
				{do: "untick Flour", list: "-+ Flour 800 g delivery"},
			},
		},
		"a need in another unit than what is held makes an item of its own": {
			func(h *home) {
				h.dish("Bread", 0, "Flour:500 g")
				h.dish("Cake", 0, "Flour:2 scoops")
				h.meal(1, "Bread")
				h.meal(2, "Cake")
			},
			[]step{
				{do: "create Flour pantry count 500 g", list: "- Flour 2 scoops delivery", kitchen: "Flour pantry 500 g"},
				{do: "tick Flour", list: "x Flour 2 scoops delivery", kitchen: "Flour pantry 2 scoops; Flour pantry 500 g"},
				{do: "untick Flour", list: "- Flour 2 scoops delivery", kitchen: "Flour pantry 500 g"},
			},
		},
		"a tick without a number does not cover a need with one": {
			func(h *home) {
				h.dish("Stew", 0, "Eggs:2")
				h.dish("Sauce", 0, "Eggs:some")
				h.meal(1, "Stew")
				h.meal(2, "Sauce")
			},
			[]step{
				{do: "look", list: "- Eggs some delivery; - Eggs 2 delivery"},
				{do: "tick Eggs/some", list: "x Eggs some delivery; - Eggs 2 delivery", kitchen: "Eggs pantry plenty"},
				{do: "tick Eggs/2", list: "x Eggs some delivery; x Eggs 2 delivery", kitchen: "Eggs pantry 2; Eggs pantry plenty"},
			},
		},
		"what a tick makes plenty does not cover the same food in another unit": {
			func(h *home) {
				h.dish("Bread", 0, "Flour:500 g")
				h.dish("Cake", 0, "Flour:2 scoops")
				h.meal(1, "Bread")
				h.meal(3, "Cake")
			},
			[]step{
				{do: "create Flour pantry level little", list: "- Flour 500 g delivery; - Flour 2 scoops delivery", kitchen: "Flour pantry little"},
				{do: "tick Flour/500", list: "x Flour 500 g delivery; - Flour 2 scoops delivery", kitchen: "Flour pantry plenty"},
				{do: "wait 2", list: "- Flour 2 scoops delivery", kitchen: "Flour pantry plenty"},
				{do: "set Flour level plenty", kitchen: "Flour pantry plenty"},
			},
		},
		"buying what was added does not cover a need in another unit": {
			func(h *home) { h.dish("Cake", 0, "Flour:2 scoops"); h.meal(3, "Cake") },
			[]step{
				{do: "add Flour delivery 100 g", list: "-+ Flour 100 g delivery; - Flour 2 scoops delivery"},
				{do: "tick Flour/100", list: "x+ Flour 100 g delivery; - Flour 2 scoops delivery", kitchen: "Flour pantry 100 g"},
				{do: "wait 1", list: "- Flour 2 scoops delivery", kitchen: "Flour pantry 100 g"},
				{do: "type Flour 100 100", kitchen: "Flour pantry 100 g"},
			},
		},
		"what was bought for a meal since unplanned does not cover another unit": {
			func(h *home) {
				h.dish("Bread", 0, "Flour:500 g")
				h.dish("Cake", 0, "Flour:2 scoops")
				h.meal(1, "Bread")
				h.meal(3, "Cake")
			},
			[]step{
				{do: "look", list: "- Flour 500 g delivery; - Flour 2 scoops delivery"},
				{do: "tick Flour/500", list: "x Flour 500 g delivery; - Flour 2 scoops delivery", kitchen: "Flour pantry 500 g"},
				{do: "unplan Bread", list: "x Flour 500 g delivery; - Flour 2 scoops delivery", kitchen: "Flour pantry 500 g"},
			},
		},
		"what a person counted still covers another unit after more is bought": {
			func(h *home) {
				h.dish("Bread", 0, "Flour:500 g")
				h.dish("Cake", 0, "Flour:2 scoops")
				h.meal(1, "Bread")
				h.meal(3, "Cake")
			},
			[]step{
				{do: "create Flour pantry count 600 g", kitchen: "Flour pantry 600 g"},
				{do: "add Flour delivery 300 g", list: "-+ Flour 300 g delivery", kitchen: "Flour pantry 600 g"},
				{do: "tick Flour", list: "x+ Flour 300 g delivery", kitchen: "Flour pantry 900 g"},
				{do: "wait 2", kitchen: "Flour pantry 400 g"},
			},
		},
		"a row bought in two goes shows, and gives back, all of it": {
			func(h *home) { h.dish("Stew", 0, "Flour:500 g"); h.meal(1, "Stew") },
			[]step{
				{do: "tick Flour", list: "x Flour 500 g delivery", kitchen: "Flour pantry 500 g"},
				{do: "unplan Stew", list: "x Flour 500 g delivery", kitchen: "Flour pantry 500 g"},
				{do: "add Flour delivery 300 g", list: "-+ Flour 300 g delivery", kitchen: "Flour pantry 500 g"},
				{do: "tick Flour", list: "x+ Flour 800 g delivery", kitchen: "Flour pantry 800 g"},
				{do: "untick Flour", list: "-+ Flour 300 g delivery"},
			},
		},
		"what is added after a tick is all that is left once the meal is gone": {
			func(h *home) { h.dish("Stew", 0, "Flour:500 g"); h.meal(1, "Stew") },
			[]step{
				{do: "tick Flour", list: "x Flour 500 g delivery", kitchen: "Flour pantry 500 g"},
				{do: "add Flour delivery 300 g", list: "-+ Flour 300 g delivery", kitchen: "Flour pantry 500 g"},
				{do: "unplan Stew", list: "-+ Flour 300 g delivery", kitchen: "Flour pantry 500 g"},
				{do: "add Flour delivery 100 g", list: "-+ Flour 100 g delivery", kitchen: "Flour pantry 500 g"},
				{do: "untick Flour", list: "-+ Flour 100 g delivery"},
			},
		},
		"a day passing before an untick asks only for what later days need and what was added": {
			func(h *home) { h.dish("Stew", 0, "Flour:500 g"); h.meal(0, "Stew"); h.meal(1, "Stew") },
			[]step{
				{do: "tick Flour", list: "x Flour 1 kg delivery", kitchen: "Flour pantry 1000 g"},
				{do: "add Flour delivery 300 g", list: "-+ Flour 300 g delivery", kitchen: "Flour pantry 1000 g"},
				{do: "wait 1", list: "-+ Flour 300 g delivery", kitchen: "Flour pantry 500 g"},
				{do: "untick Flour", list: "-+ Flour 800 g delivery"},
			},
		},
		"a need that shrank is asked for again less what was there before": {
			func(h *home) {
				h.dish("Stew", 0, "Flour:500 g")
				h.dish("Soup", 0, "Flour:500 g")
				h.meal(1, "Stew")
				h.meal(2, "Soup")
			},
			[]step{
				{do: "create Flour pantry count 200 g", list: "- Flour 800 g delivery", kitchen: "Flour pantry 200 g"},
				{do: "tick Flour", list: "x Flour 800 g delivery", kitchen: "Flour pantry 1000 g"},
				{do: "unplan Soup", list: "x Flour 800 g delivery", kitchen: "Flour pantry 1000 g"},
				{do: "add Flour delivery 300 g", list: "-+ Flour 300 g delivery", kitchen: "Flour pantry 1000 g"},
				{do: "untick Flour", list: "-+ Flour 600 g delivery", kitchen: "Flour pantry 200 g"},
			},
		},
		"a thing used up and added again stays on the list after its meal is unplanned": {
			func(h *home) { h.dish("Stew", 0, "Tea:some"); h.meal(1, "Stew") },
			[]step{
				{do: "add Tea delivery", list: "-+ Tea some delivery"},
				{do: "tick Tea", list: "x+ Tea some delivery", kitchen: "Tea pantry plenty"},
				{do: "set Tea level none", list: "-+ Tea some delivery", kitchen: "Tea pantry none"},
				{do: "add Tea delivery", list: "-+ Tea some delivery", kitchen: "Tea pantry none"},
				{do: "unplan Stew", list: "-+ Tea delivery", kitchen: "Tea pantry none"},
				{do: "wait 2", list: "-+ Tea delivery", kitchen: "Tea pantry none"},
			},
		},
		"one unit used up and another bought are undone apart": {
			func(h *home) {
				h.dish("Bread", 0, "Flour:500 g")
				h.dish("Cake", 0, "Flour:2 scoops")
				h.meal(1, "Bread")
				h.meal(3, "Cake")
			},
			[]step{
				{do: "create Flour pantry count 0 g", list: "- Flour 500 g delivery; - Flour 2 scoops delivery", kitchen: "Flour pantry 0 g"},
				{do: "tick Flour/500", list: "x Flour 500 g delivery; - Flour 2 scoops delivery", kitchen: "Flour pantry 500 g"},
				{do: "step Flour 500 0", list: "- Flour 500 g delivery; - Flour 2 scoops delivery", kitchen: "Flour pantry 0 g"},
				{do: "tick Flour/2", list: "- Flour 500 g delivery; x Flour 2 scoops delivery", kitchen: "Flour pantry 0 g; Flour pantry 2 scoops"},
				{do: "untick Flour/500", list: "- Flour 500 g delivery; x Flour 2 scoops delivery", kitchen: "Flour pantry 0 g; Flour pantry 2 scoops"},
			},
		},
		"a day between two part ticks keeps both to be undone": {
			func(h *home) { h.dish("Stew", 0, "Flour:500 g"); h.meal(0, "Stew"); h.meal(3, "Stew") },
			[]step{
				{do: "tick Flour 600 g", list: "- Flour 400 g delivery", kitchen: "Flour pantry 600 g"},
				{do: "wait 1", list: "- Flour 400 g delivery", kitchen: "Flour pantry 100 g"},
				{do: "tick Flour 100 g", list: "- Flour 300 g delivery", kitchen: "Flour pantry 200 g"},
				{do: "untick Flour", list: "- Flour 500 g delivery"},
			},
		},
		"what was added and bought is asked for again when its tick is undone on a later day": {
			func(h *home) { h.dish("Stew", 0, "Rice:200 g"); h.meal(3, "Stew") },
			[]step{
				{do: "add Rice delivery 100 g", list: "-+ Rice 300 g delivery"},
				{do: "tick Rice", list: "x+ Rice 300 g delivery", kitchen: "Rice pantry 300 g"},
				{do: "wait 1", list: "x+ Rice 300 g delivery", kitchen: "Rice pantry 300 g"},
				{do: "untick Rice", list: "-+ Rice 300 g delivery"},
			},
		},
		"a member who joins after a tick asks for their share alone": {
			func(h *home) { h.dish("Stew", 4, "Beef:1 kg"); h.meal(1, "Stew") },
			[]step{
				{do: "tick Beef", list: "x Beef 250 g delivery", kitchen: "Beef pantry 0.25 kg"},
				{do: "join", list: "- Beef 250 g delivery", kitchen: "Beef pantry 0.25 kg"},
			},
		},
		"an emptied item bought into again is there after the tick is undone": {
			func(h *home) { h.dish("Stew", 0, "Flour:500 g"); h.meal(0, "Stew") },
			[]step{
				{do: "tick Flour", list: "x Flour 500 g delivery", kitchen: "Flour pantry 500 g"},
				{do: "wait 1", kitchen: "Flour pantry 0 g"},
				{do: "meal 3 Stew", list: "- Flour 500 g delivery", kitchen: "Flour pantry 0 g"},
				{do: "tick Flour", list: "x Flour 500 g delivery", kitchen: "Flour pantry 500 g"},
				{do: "untick Flour", list: "- Flour 500 g delivery", kitchen: "Flour pantry 0 g"},
			},
		},
		"adding without a number what is asked for in any unit changes nothing": {
			func(h *home) { h.dish("Stew", 0, "Milk:1 l"); h.meal(1, "Stew") },
			[]step{
				{do: "add Milk market", list: "- Milk 1 l delivery"},
				{do: "tick Milk", list: "x Milk 1 l delivery", kitchen: "Milk pantry 1 l"},
				{do: "add Milk market", list: "-+ Milk market; x Milk 1 l market", kitchen: "Milk pantry 1 l"},
			},
		},
		"less than was asked for goes to the plan's need first": {
			func(h *home) { h.dish("Stew", 0, "Flour:500 g"); h.meal(1, "Stew") },
			[]step{
				{do: "add Flour delivery 300 g", list: "-+ Flour 800 g delivery"},
				{do: "tick Flour 600 g", list: "-+ Flour 200 g delivery", kitchen: "Flour pantry 600 g"},
				{do: "wait 2", list: "-+ Flour 200 g delivery", kitchen: "Flour pantry 100 g"},
			},
		},
		"undoing a tick leaves the plenty of an earlier one": {
			func(*home) {},
			[]step{
				{do: "add Bread delivery", list: "-+ Bread delivery"},
				{do: "tick Bread", list: "x+ Bread delivery", kitchen: "Bread pantry plenty"},
				{do: "wait 1", kitchen: "Bread pantry plenty"},
				{do: "add Bread delivery", list: "-+ Bread delivery", kitchen: "Bread pantry plenty"},
				{do: "tick Bread", list: "x+ Bread delivery", kitchen: "Bread pantry plenty"},
				{do: "untick Bread", list: "-+ Bread delivery", kitchen: "Bread pantry plenty"},
			},
		},
		"an addition bought and closed is no part of a later need": {
			func(h *home) { h.dish("Brew", 0, "Tea:3 packs") },
			[]step{
				{do: "add Tea delivery 1 packs", list: "-+ Tea 1 packs delivery"},
				{do: "tick Tea", list: "x+ Tea 1 packs delivery", kitchen: "Tea pantry 1 packs"},
				{do: "wait 1", kitchen: "Tea pantry 1 packs"},
				{do: "meal 3 Brew", list: "- Tea 2 packs delivery", kitchen: "Tea pantry 1 packs"},
			},
		},
		"an addition is over once what was bought for it closes, whatever else its row has open": {
			func(h *home) { h.dish("Brew", 0, "Tea:3 packs") },
			[]step{
				{do: "add Tea delivery 1 packs", list: "-+ Tea 1 packs delivery"},
				{do: "tick Tea", list: "x+ Tea 1 packs delivery", kitchen: "Tea pantry 1 packs"},
				{do: "meal 3 Brew", list: "-+ Tea 2 packs delivery", kitchen: "Tea pantry 1 packs"},
				{do: "tick Tea", list: "x+ Tea 3 packs delivery", kitchen: "Tea pantry 3 packs"},
				{do: "wait 1", list: "x Tea 2 packs delivery", kitchen: "Tea pantry 3 packs"},
			},
		},
		"a row the list no longer has cannot be moved": {
			func(*home) {},
			[]step{
				{do: "add Tea delivery", list: "-+ Tea delivery"},
				{do: "remove Tea"},
				{do: "move Tea market", refused: NotFound},
				{do: "add Tea elsewhere", refused: Invalid},
				{do: "add Tea delivery 0 g", refused: Invalid},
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

func TestAnAdditionIsReplacedUnseenOnlyWhenNoneOfItIsLeftToBuy(t *testing.T) {
	t.Parallel()
	for name, c := range map[string]struct {
		amount string
		bought bool
		want   Code
	}{
		"to buy, with a number":    {"100 g", false, Changed},
		"to buy, without a number": {"two jars", false, Changed},
		"bought":                   {"100 g", true, ""},
	} {
		h := newHome(t)
		h.steps(step{do: "add Tea delivery " + c.amount, list: "-+ Tea " + c.amount + " delivery"})
		if c.bought {
			h.steps(step{do: "tick Tea", list: "x+ Tea 100 g delivery", kitchen: "Tea pantry 100 g"})
		}
		next := map[string]string{"100 g": "300 g", "two jars": "a bunch"}[c.amount]
		if err := h.command("shop.add", map[string]any{"name": "Tea", "amount": next, "was": ""}); code(err) != c.want || err != nil && c.want == "" {
			t.Errorf("%s: %v, want refusal %q", name, err, c.want)
		}
	}
}

func TestUntickSaysTheKitchenWasKeptOnlyWhenAPersonChangedIt(t *testing.T) {
	t.Parallel()
	for between, want := range map[string]bool{"look": false, "wait 1": false, "set Flour level plenty": true} {
		h := newHome(t)
		h.dish("Stew", 0, "Flour:500 g")
		h.meal(0, "Stew")
		h.meal(2, "Stew")
		h.state()
		for _, line := range []string{"create Flour pantry level little", "tick Flour 100 g", between} {
			if err := h.run(line); err != nil {
				t.Fatal(line, err)
			}
			h.state()
		}
		r, err := h.do(alex, "shop.untick", `{"row":"mass::flour"}`)
		if err != nil || r.KitchenKept != want {
			t.Errorf("%s: kept %t, %v", between, r.KitchenKept, err)
		}
	}
}

func TestShopRowListsEachNeedWithItsDate(t *testing.T) {
	t.Parallel()
	h := newHome(t)
	h.dish("Stew", 0, "Onion:1", "Onion:1")
	h.dish("Borscht", 0, "Onion:1")
	h.meal(2, "Stew")
	h.meal(1, "Stew")
	h.meal(1, "Borscht")
	h.meal(-1, "Borscht")

	s := h.see(t, context.Background(), alex)
	var got []string
	for _, n := range s.Shop[0].Needs {
		got = append(got, n.Date+" "+n.DishName+" "+n.DishID)
	}
	want := "2030-03-14 Borscht dish-Borscht, 2030-03-14 Stew dish-Stew, 2030-03-15 Stew dish-Stew"
	if strings.Join(got, ", ") != want {
		t.Errorf("needs %v", got)
	}
	if len(s.Lists) != 3 || s.Lists[0].ID != ListMarket || s.Lists[2].Day != "Wed" {
		t.Errorf("lists %+v", s.Lists)
	}
}

func TestShopNeverListsASettledDayWhenTheZoneMovesBack(t *testing.T) {
	t.Parallel()
	h := newHome(t)
	h.dish("Stew", 0, "Onion:1")
	h.meal(0, "Stew")
	h.clock = time.Date(2030, 3, 14, 0, 30, 0, 0, time.UTC)
	h.state()
	h.exec("UPDATE household SET time_zone = 'America/Lima'")

	if list, _ := h.state(); list != "" {
		t.Errorf("listed %q", list)
	}
	// What is added on the repeated day can still be ticked and unticked.
	h.steps(
		step{do: "add Tea delivery", list: "-+ Tea delivery"},
		step{do: "tick Tea", list: "x+ Tea delivery", kitchen: "Tea pantry plenty"},
		step{do: "untick Tea", list: "-+ Tea delivery"},
	)
}
