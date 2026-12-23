package planner

import (
	"context"
	"encoding/json"
	"fmt"
	"maps"
	"math"
	"math/rand/v2"
	"slices"
	"strconv"
	"strings"
	"testing"

	"github.com/nzatsepina/nutrition/internal/amount"
)

// How the words of the random households are to be understood, written out so that the rules are
// checked against something other than themselves. A kind is the start of a row's key.
var (
	kindOfUnit = map[string]string{"": "pieces:", "large": "pieces:", "g": "mass:", "kg": "mass:", "ml": "volume:", "l": "volume:",
		"cup": "other:cup", "cups": "other:cup", "scoops": "other:scoop", "pack": "other:pack", "packs": "other:pack"}
	randomAmounts = map[string]struct {
		kind  string
		milli float64
	}{
		"some": {"other:", 0}, "2": {"pieces:", 2000}, "3": {"pieces:", 3000},
		"100 g": {"mass:", 100_000}, "500 g": {"mass:", 500_000}, "1 kg": {"mass:", 1_000_000},
		"2 scoops": {"other:scoop", 2000}, "1 cup": {"other:cup", 1000}, "1 pack": {"other:pack", 1000},
		"200 ml": {"volume:", 200_000}, "1 l": {"volume:", 1_000_000},
		"500 grams": {"mass:", 500_000}, "1 litre": {"volume:", 1_000_000}, "2 large": {"pieces:", 2000},
	}
	// What a cup is of the names that are known foods.
	randomCups = map[string]struct {
		kind  string
		milli float64
	}{"flour": {"mass:", 167_500}, "milk": {"volume:", 250_000}}
	randomDishes = []struct {
		name     string
		serves   int
		versions [2][]Ingredient
	}{
		{"Bread", 0, [2][]Ingredient{{{"Flour", "500 grams"}, {"Flour", "1 cup"}}, {{"Flour", "2 scoops"}, {"Tea", "1 cup"}}}},
		{"Cake", 3, [2][]Ingredient{{{"Flour", "2 scoops"}, {"Eggs", "2 large"}, {"Milk", "200 ml"}, {"Milk", "1 cup"}}, {{"Flour", "100 g"}, {"Eggs", "some"}}}},
		{"Sauce", 0, [2][]Ingredient{{{"Flour", "some"}, {"Eggs", "some"}, {"Milk", "1 litre"}}, {{"Milk", "1 pack"}, {"Eggs", "3"}}}},
		{"Brew", 2, [2][]Ingredient{{{"Tea", "some"}}, {{"Tea", "1 pack"}, {"Milk", "200 ml"}}}},
	}
	randomNames = []string{"Flour", "Eggs", "Milk", "Tea"}
)

// randomHome is a household to which anything may happen, in any order.
type randomHome struct {
	*home
	r       *rand.Rand
	today   int
	meals   map[int][]int // dishes by day
	version []int         // of each dish's ingredients
	trail   []string
	now     scene
}

type heldItem struct {
	name, kind, unit, level string
	amount, bought          int64
	ticked                  map[string]int64 // what is left of what ticks bought, by row
	whole                   map[string]int64 // how many of them bought all the row asked
	removed                 bool
}

type ticket struct {
	row, item string
	level     bool // the item was kept by level
	amount    int64
	toAdded   int64
	open      bool
	all       string // the whole record but its list
}

// scene is all there is to see at one moment.
type scene struct {
	shop    map[string]ShopRow
	list    string
	items   map[string]heldItem
	left    map[string]int64 // to buy of what was added, by row
	tickets map[int64]ticket
	enough  map[string]bool // the items the kitchen says there is enough of
	stored  string          // the kitchen and the additions as they are stored
}

func TestShoppingHoldsWhateverOrderThingsHappenIn(t *testing.T) {
	t.Parallel()
	for seed := range uint64(10) {
		t.Run(strconv.FormatUint(seed, 10), func(t *testing.T) {
			t.Parallel()
			h := &randomHome{home: newHome(t), r: rand.New(rand.NewPCG(seed, 7)), meals: map[int][]int{},
				version: make([]int, len(randomDishes))}
			for _, d := range randomDishes {
				h.dish(d.name, d.serves)
			}
			for i := range randomDishes {
				h.cook(i, 0)
			}
			h.now = h.look()
			for range 6 {
				for range 8 {
					h.anything()
				}
				h.tickAndUntickAll()
			}
		})
	}
}

func (h *randomHome) fail(format string, args ...any) {
	h.t.Helper()
	h.t.Fatalf("%s\nafter\n%s\nlist %s\nstored\n%s", fmt.Sprintf(format, args...), strings.Join(h.trail, "\n"),
		h.now.list, h.now.stored)
}

func (h *randomHome) cook(dish, version int) {
	h.version[dish] = version
	raw, err := json.Marshal(randomDishes[dish].versions[version])
	if err != nil {
		h.t.Fatal(err)
	}
	h.exec("UPDATE dish SET ingredients = ? WHERE id = ?", string(raw), h.ids[randomDishes[dish].name])
}

func (h *randomHome) look() scene {
	h.t.Helper()
	snapshot := h.see(h.t, context.Background(), alex)
	s := scene{shop: map[string]ShopRow{}, items: map[string]heldItem{}, left: map[string]int64{}, tickets: map[int64]ticket{},
		enough: map[string]bool{}}
	list, err := json.Marshal(snapshot.Shop)
	if err != nil {
		h.t.Fatal(err)
	}
	s.list = string(list)
	for _, r := range snapshot.Shop {
		s.shop[r.Row] = r
	}
	read := func(query string, row func(scan func(...any))) {
		rows, err := h.db.Query(query)
		if err != nil {
			h.t.Fatal(err)
		}
		defer func() { _ = rows.Close() }()
		for rows.Next() {
			row(func(into ...any) {
				if err := rows.Scan(into...); err != nil {
					h.t.Fatal(err)
				}
			})
		}
		if err := rows.Err(); err != nil {
			h.t.Fatal(err)
		}
	}
	read(`SELECT id, name, kind, unit, coalesce(level, ''), coalesce(amount, 0), bought, ticked_rows, removed_at IS NOT NULL,
		concat_ws('|', id, name, place, use_soon, kind, amount, unit, level, bought, ticked_rows, by_tick, removed_at)
		FROM kitchen ORDER BY rowid`, func(scan func(...any)) {
		var i heldItem
		var id, ticked, all string
		scan(&id, &i.name, &i.kind, &i.unit, &i.level, &i.amount, &i.bought, &ticked, &i.removed, &all)
		i.ticked, i.whole = map[string]int64{}, map[string]int64{}
		for line := range strings.Lines(ticked) {
			var key string
			var left, whole int64
			if n, _ := fmt.Sscanf(line, "%s\t%d\t%d", &key, &left, &whole); n != 3 || left < 0 || whole < 0 || left+whole == 0 {
				h.fail("%s was ticked for %q", id, line)
			}
			i.ticked[key] = left
			if whole > 0 {
				i.whole[key] = whole
			}
		}
		s.items[id] = i
		s.stored += strings.ReplaceAll(all, "\n", " ") + "\n"
	})
	read("SELECT row_key, to_buy, concat_ws('|', '+', row_key, name, unit, words, to_buy) FROM added_item ORDER BY row_key",
		func(scan func(...any)) {
			var row, all string
			var left int64
			scan(&row, &left, &all)
			s.left[row] = left
			s.stored += all + "\n"
		})
	read(`SELECT id, row_key, amount, to_added, kitchen_id, kitchen_added IS NULL,
		last_needed > (SELECT settled_through FROM household), concat_ws('|', row_key, name, amount, unit, words,
		last_needed, ticked_on, to_added, kitchen_id, kitchen_added, ticked_row, made_item) FROM purchase`, func(scan func(...any)) {
		var id int64
		var p ticket
		scan(&id, &p.row, &p.amount, &p.toAdded, &p.item, &p.level, &p.open, &p.all)
		s.tickets[id] = p
	})
	for _, k := range snapshot.Kitchen {
		i := s.items[k.ID]
		s.enough[k.ID] = k.Standing == StandingEnough
		if k.Level != nil && (*k.Level == LevelPlenty) != (len(i.whole) > 0 || i.level == LevelPlenty) {
			h.fail("%s shows %s", k.Name, *k.Level)
		}
	}
	return s
}

// meant is a row's kind and how much of it an amount of a thing is.
func meant(name, text string) (kind string, milli float64) {
	if cup, ok := randomCups[amount.Key(name)]; ok && text == "1 cup" {
		return cup.kind, cup.milli
	}
	return randomAmounts[text].kind, randomAmounts[text].milli
}

// need is what the meals from today on ask of one kind of unit of a thing; 1 when it is asked
// for without a number.
func (h *randomHome) need(kind, name string) int64 {
	sum, asked := 0.0, false
	for day, dishes := range h.meals {
		for _, dish := range dishes {
			d := randomDishes[dish]
			for _, in := range d.versions[h.version[dish]] {
				is, milli := meant(in.Name, in.Amount)
				if day < h.today || amount.Key(in.Name) != name || is != kind {
					continue
				}
				asked = true
				if d.serves > 0 {
					milli *= float64(h.members) / float64(d.serves)
				}
				sum += milli
			}
		}
	}
	if kind == "other:" && asked {
		return 1
	}
	return int64(math.Round(sum/10)) * 10
}

// asks is what a row is to ask: what the plan needs less the kitchen, and what is left of what
// was added.
func (h *randomHome) asks(s scene, row string) (asks int64, counted bool) {
	cut := strings.LastIndex(row, ":")
	kind, name := row[:cut], row[cut+1:]
	short, covered, tickedFor := h.need(kind, name), false, int64(0)
	spare := map[string]int64{}
	for _, i := range s.items {
		if i.removed || amount.Key(i.name) != name {
			continue
		}
		if i.kind == KindLevel {
			bought, ticked := i.ticked[row]
			covered = covered || ticked && kind == "other:" || i.level == LevelSome || i.level == LevelPlenty
			tickedFor += bought
			continue
		}
		spare[kindOfUnit[i.unit]] += i.amount - i.bought
		if kindOfUnit[i.unit] == kind {
			counted = true
			short -= i.amount
		}
	}
	for k, milli := range spare {
		covered = covered || milli-h.need(k, name) >= 10
	}
	short -= tickedFor
	if short < 10 && kind != "other:" || !counted && covered {
		short = 0
	}
	return short + s.left[row], counted
}

// check compares the list with the reference, and what a change to one row did to the rest.
func (h *randomHome) check(did, row string) {
	h.t.Helper()
	was, now := h.now, h.look()
	h.now = now
	rows := map[string]bool{}
	for key := range now.shop {
		rows[key] = true
	}
	for _, name := range randomNames {
		for text := range randomAmounts {
			kind, _ := meant(name, text)
			rows[kind+":"+amount.Key(name)] = true
		}
	}
	for key := range rows {
		asks, counted := h.asks(now, key)
		kind, _, _ := strings.Cut(key, "::")
		if kind != "other" {
			short := h.need(key[:strings.LastIndex(key, ":")], key[strings.LastIndex(key, ":")+1:])
			for _, i := range now.items {
				if !i.removed && i.kind == KindCount && kindOfUnit[i.unit]+":"+amount.Key(i.name) == key {
					short -= i.amount
				}
				if !i.removed && amount.Key(i.name) == key[strings.LastIndex(key, ":")+1:] {
					short -= i.ticked[key]
				}
			}
			if counted && asks < short-10 {
				h.fail("%s asks %d of the %d it is short", key, asks, short)
			}
		}
		var open int64
		ticked := false
		for _, p := range now.tickets {
			if p.open && p.row == key {
				ticked, open = true, open+p.amount
			}
		}
		shown, listed := now.shop[key]
		h.checkBuy(key, shown, now)
		if listed {
			h.checkAdded(shown, now)
		}
		if listed != (asks > 0 || ticked) || listed && shown.Ticked != (asks == 0) {
			h.fail("%s asks %d, open %t: listed %t, %+v", key, asks, ticked, listed, shown)
		}
		if asks == 0 {
			asks = open
		}
		if listed && kind != "other" {
			q, _ := amount.Read("1 " + shown.Unit)
			q.Milli = asks
			if got := strings.TrimSpace(shown.Amount + " " + shown.Unit); got != q.String() {
				h.fail("%s shows %s, should be %s", key, got, q)
			}
		}
		h.checkOthers(did, row, key, was, now)
		h.checkEnough(key, counted, now)
	}
	if did == "tick" {
		h.checkTick(row, was, now)
	}
	for id, i := range now.items {
		if i.bought < 0 || i.bought > i.amount {
			h.fail("%s: %d bought of %d", id, i.bought, i.amount)
		}
	}
	for id, p := range now.tickets {
		if old, had := was.tickets[id]; had && old.all != p.all {
			h.fail("a purchase changed from %s to %s", old.all, p.all)
		}
	}
	if did == "untick" {
		h.checkTaken(row, was, now)
	}
}

// checkOthers sees that changing one row leaves what the others ask, and what was added to them.
func (h *randomHome) checkOthers(did, row, key string, was, now scene) {
	h.t.Helper()
	if key != row {
		if was.left[key] != now.left[key] {
			h.fail("%s of %q left %d of what was added to %s, not %d", did, row, now.left[key], key, was.left[key])
		}
	}
	if row == "" || key == row {
		return
	}
	before, _ := h.asks(was, key)
	after, _ := h.asks(now, key)
	if before == after {
		return
	}
	// Bought food that a person has since counted or renamed goes with an untick, and what it covered
	// is asked for again.
	for id, i := range was.items {
		n := now.items[id]
		edited := n.amount-n.bought < i.amount-i.bought || !strings.HasSuffix(row, ":"+amount.Key(i.name))
		if did == "untick" && after > before && n.amount < i.amount && edited {
			return
		}
	}
	h.fail("%s of %s changed %s from %d to %d", did, row, key, before, after)
}

// checkEnough sees that nothing the plan is short of has a kitchen item saying enough. A counted
// item speaks for its own unit, or for the units nothing is counted in.
func (h *randomHome) checkEnough(row string, counted bool, now scene) {
	h.t.Helper()
	asks, _ := h.asks(now, row)
	if asks == now.left[row] {
		return
	}
	name := row[strings.LastIndex(row, ":")+1:]
	for id, i := range now.items {
		if !now.enough[id] || amount.Key(i.name) != name {
			continue
		}
		own := kindOfUnit[i.unit]
		if i.kind == KindLevel || own+":"+name == row || !counted && h.need(own, name) == 0 {
			h.fail("%s asks %d, and the kitchen says enough of %+v", row, asks, i)
		}
	}
}

// checkTick sees that a tick lowers what its row asks by no more than it bought.
func (h *randomHome) checkTick(row string, was, now scene) {
	h.t.Helper()
	before, _ := h.asks(was, row)
	after, _ := h.asks(now, row)
	for id, p := range now.tickets {
		if _, had := was.tickets[id]; !had {
			after += p.amount
		}
	}
	if kind, _, _ := strings.Cut(row, "::"); kind != "other" && after < before {
		h.fail("%s asked %d, and %d with what the tick bought", row, before, after)
	}
	for id, p := range now.tickets {
		if _, had := was.tickets[id]; !had && (p.toAdded > was.left[row] || now.left[row] != was.left[row]-p.toAdded) {
			h.fail("of the %d added to %s the tick took %d and left %d", was.left[row], row, p.toAdded, now.left[row])
		}
	}
}

// usualPack is the least usual size that holds so many thousandths of a kind of unit.
func usualPack(kind string, milli int64) int64 {
	if kind != "mass:" && kind != "volume:" {
		return int64(math.Ceil(float64(milli)/1000)) * 1000
	}
	sizes := []float64{0.01, 0.025, 0.05, 0.1, 0.25, 0.5, 0.75, 1}
	for size := 1.5; sizes[len(sizes)-1]*1e6 < float64(milli); size += 0.5 {
		sizes = append(sizes, size)
	}
	i := slices.IndexFunc(sizes, func(size float64) bool { return size*1e6 >= float64(milli) })
	return int64(math.Round(sizes[i] * 1e6))
}

// checkBuy sees that a row says to buy the usual pack for what it asks, that each need is on the
// row its own name and amount put it on, and that no known food is on the list or in the kitchen in cups.
func (h *randomHome) checkBuy(key string, shown ShopRow, now scene) {
	h.t.Helper()
	cut := strings.LastIndex(key, ":")
	kind, name := key[:cut], key[cut+1:]
	_, solid := randomCups[name]
	if solid && kind == "other:cup" && shown.Row != "" {
		h.fail("%s is listed", key)
	}
	for id, i := range now.items {
		if _, ok := randomCups[amount.Key(i.name)]; ok && strings.HasPrefix(i.unit, "cup") {
			h.fail("%s holds cups of %s", id, i.name)
		}
	}
	if shown.Row == "" {
		return
	}
	want := strings.TrimSpace(shown.Amount + " " + shown.Unit)
	if asks, _ := h.asks(now, key); asks > now.left[key] && kind != "other:" {
		q, _ := amount.Read("1 " + shown.Unit)
		q.Milli = usualPack(kind, asks)
		want = q.String()
	}
	if shown.Buy != want {
		h.fail("%s says to buy %s, not %s", key, shown.Buy, want)
	}
	asked := map[string]bool{}
	for day, dishes := range h.meals {
		for _, dish := range dishes {
			for _, in := range randomDishes[dish].versions[h.version[dish]] {
				if is, _ := meant(in.Name, in.Amount); day >= h.today && is == kind && amount.Key(in.Name) == name {
					asked[addDays("2030-03-13", day)+randomDishes[dish].name] = true
				}
			}
		}
	}
	for _, n := range shown.Needs {
		if !asked[n.Date+n.DishName] {
			h.fail("%s is not needed by %+v", key, n)
		}
	}
	if len(shown.Needs) != len(asked) {
		h.fail("%s has the needs %v, not %v", key, shown.Needs, asked)
	}
}

// checkAdded sees that a row says all that is left to buy of what was added to it, and no more.
func (h *randomHome) checkAdded(shown ShopRow, now scene) {
	h.t.Helper()
	left := now.left[shown.Row]
	if (shown.AddedAmount != nil) != (left > 0) {
		h.fail("%d added is left of %+v", left, shown)
	}
	if shown.AddedAmount == nil || strings.HasPrefix(shown.Row, "other::") {
		return
	}
	if q, _ := amount.Read(*shown.AddedAmount); q.Milli != left {
		h.fail("%d added to %s is left, and it says %s", left, shown.Row, *shown.AddedAmount)
	}
}

// held is how much of a row the kitchen has: counted, and bought into items kept by level.
func held(s scene, row string) (milli int64) {
	for _, i := range s.items {
		if i.removed || !strings.HasSuffix(row, ":"+amount.Key(i.name)) {
			continue
		}
		milli += i.ticked[row]
		if i.kind == KindCount && strings.HasPrefix(row, kindOfUnit[i.unit]+":") {
			milli += i.amount
		}
	}
	return milli
}

// checkPack sees that buying what a row said to buy shows just that and adds it to the kitchen, and
// that the plan may then grow by the rest of the pack.
func (h *randomHome) checkPack(row ShopRow, was scene) {
	h.t.Helper()
	shown := h.now.shop[row.Row]
	asked, counted := h.asks(was, row.Row)
	// A need that food in another unit covered is asked for once something is counted in its own.
	guessed := !counted && asked == was.left[row.Row] && len(row.Needs) > 0
	if got := strings.TrimSpace(shown.Amount + " " + shown.Unit); !guessed && (!shown.Ticked || got != row.Buy) {
		h.fail("%s bought is %+v", row.Buy, shown)
	}
	buy, numbered := amount.Read(row.Buy)
	if !numbered || strings.HasPrefix(row.Row, "other::") {
		return
	}
	if got := held(h.now, row.Row) - held(was, row.Row); got < buy.Milli-9 || got > buy.Milli {
		h.fail("%s bought put %d into the kitchen", row.Buy, got)
	}
	rest := (buy.Milli - asked) / 10
	if rest <= 0 || asked == was.left[row.Row] {
		return
	}
	date := addDays("2030-03-13", h.today+5)
	unit := map[string]string{"mass": "g", "volume": "ml", "other": row.Unit}[strings.SplitN(row.Row, ":", 2)[0]]
	h.exec(`INSERT INTO dish (id, name, ingredients) VALUES ('more', 'More', ?)`,
		fmt.Sprintf(`[{"name":%q,"amount":"%d.%02d %s"}]`, row.Name, rest/100, rest%100, unit))
	h.exec("INSERT INTO meal (date, slot, dish_id) VALUES (?, 'main', 'more')", date)
	if grown := h.look().shop[row.Row]; !grown.Ticked {
		h.fail("a need no larger than the rest of the pack unticks %+v", grown)
	}
	h.exec("DELETE FROM meal WHERE dish_id = 'more'")
	h.exec("DELETE FROM dish WHERE id = 'more'")
}

// checkTaken sees that an untick took what the row showed as bought, or all there was.
func (h *randomHome) checkTaken(row string, was, now scene) {
	h.t.Helper()
	shown, ticked := map[string]int64{}, map[string]int64{}
	for id, p := range was.tickets {
		if p.open && p.row == row {
			if p.level {
				ticked[p.item] += p.amount
			} else {
				shown[p.item] += p.amount
			}
			if _, still := now.tickets[id]; still {
				h.fail("a purchase of %s is still there", row)
			}
		}
	}
	for id, amount := range shown {
		old, still := was.items[id]
		if !still || old.kind != KindCount || !strings.HasPrefix(row, kindOfUnit[old.unit]+":") {
			continue
		}
		if got := now.items[id].amount; got != max(old.amount-amount, 0) && got+amount-old.amount >= 10 {
			h.fail("untick of %s took %d, the row showed %d", row, old.amount-got, amount)
		}
	}
	for id, amount := range ticked {
		if old, got := was.items[id].ticked[row], now.items[id].ticked[row]; got != max(old-amount, 0) {
			h.fail("untick of %s took %d of the %d ticked, the row showed %d", row, old-got, old, amount)
		}
	}
}

func (h *randomHome) send(typ, row string, args map[string]any) {
	h.t.Helper()
	h.trail = append(h.trail, fmt.Sprint(typ, " ", args))
	err := h.command(typ, args)
	if err != nil && code(err) == "" {
		h.fail("%v", err)
	} else if err != nil {
		h.trail = append(h.trail, "  "+err.Error())
	}
	_, did, _ := strings.Cut(typ, ".")
	was := h.now
	h.check(did, row)
	if err == nil && strings.HasPrefix(typ, "kitchen.") {
		h.checkTyped(did, args, was)
	}
}

// checkTyped sees that an amount somebody types, or brings to a name, takes the place of what was
// ticked for its row, and that nothing else done to the kitchen touches what was ticked.
func (h *randomHome) checkTyped(did string, args map[string]any, was scene) {
	h.t.Helper()
	id := args["id"].(string)
	rowOf := func(i heldItem) string {
		if i.kind != KindCount {
			return ""
		}
		return kindOfUnit[i.unit] + ":" + amount.Key(i.name)
	}
	row := rowOf(h.now.items[id])
	_, amounted := args["amount"]
	_, united := args["unit"]
	typed := row != "" && (did == "create" || did == "update" && (amounted || united || row != rowOf(was.items[id])))
	for other, i := range was.items {
		_, levelled := args["level"]
		if other == id && (levelled || i.kind != h.now.items[id].kind) {
			continue
		}
		ticked, whole := maps.Clone(i.ticked), maps.Clone(i.whole)
		if typed {
			delete(ticked, row)
			delete(whole, row)
		}
		if n := h.now.items[other]; !maps.Equal(n.ticked, ticked) || !maps.Equal(n.whole, whole) {
			h.fail("%s of %s left %s ticked for %v, not %v", did, id, other, n.ticked, ticked)
		}
	}
}

func (h *randomHome) one(of []string) string { return of[h.r.IntN(len(of))] }

func (h *randomHome) tick() {
	h.t.Helper()
	keys := slices.Sorted(maps.Keys(h.now.shop))
	if len(keys) == 0 {
		return
	}
	row := h.now.shop[h.one(keys)]
	args := map[string]any{"row": row.Row, "amount": strings.TrimSpace(row.Amount + " " + row.Unit)}
	if part := map[string]string{"g": "100 g", "kg": "100 g", "l": "200 ml", "ml": "50 ml", "": "1"}[row.Unit]; h.r.IntN(3) == 0 &&
		part != "" && !strings.HasPrefix(row.Row, "other:") {
		args["amount"] = part
	} else if n := h.r.IntN(4); n < 2 {
		args["amount"] = row.Buy
	} else if n == 2 && row.Unit != "" {
		args["amount"] = "7 " + row.Unit // as seen before the row came to ask less
	}
	fresh := !row.Ticked
	for _, p := range h.now.tickets {
		fresh = fresh && (!p.open || p.row != row.Row)
	}
	if fresh {
		was := h.now
		h.send("shop.tick", row.Row, args)
		if len(h.now.tickets) != len(was.tickets)+1 {
			h.fail("a tick of what is asked bought nothing")
		}
		if args["amount"] == row.Buy {
			h.checkPack(row, was)
		}
		h.send("shop.untick", row.Row, map[string]any{"row": row.Row})
		if h.now.stored != was.stored || h.now.list != was.list {
			h.fail("a tick undone at once left something: before it, list %s\nstored\n%s", was.list, was.stored)
		}
	}
	was := h.now
	h.send("shop.tick", row.Row, args)
	h.checkBound(row.Row, args["amount"].(string), was)
}

// checkBound sees that a tick records no more than was seen, nor more than the pack for what the
// row asked.
func (h *randomHome) checkBound(row, seen string, was scene) {
	h.t.Helper()
	q, numbered := amount.Read(seen)
	most, _ := h.asks(was, row)
	if kind := row[:strings.LastIndex(row, ":")]; most > was.left[row] {
		most = usualPack(kind, most)
	}
	for id, p := range h.now.tickets {
		if _, had := was.tickets[id]; !had && numbered && !strings.HasPrefix(row, "other::") && (p.amount > q.Milli || p.amount > most) {
			h.fail("%s seen and at most %d to buy, and the tick recorded %d", seen, most, p.amount)
		}
	}
}

func (h *randomHome) untick() {
	h.t.Helper()
	if keys := slices.Sorted(maps.Keys(h.now.shop)); len(keys) > 0 {
		row := h.one(keys)
		h.send("shop.untick", row, map[string]any{"row": row})
	}
}

func (h *randomHome) untickAll() {
	h.t.Helper()
	for _, row := range slices.Sorted(maps.Keys(h.now.shop)) {
		h.send("shop.untick", row, map[string]any{"row": row})
	}
	for _, p := range h.now.tickets {
		if p.open {
			h.fail("%s is still bought", p.row)
		}
	}
}

func (h *randomHome) tickAndUntickAll() {
	h.t.Helper()
	h.untickAll()
	was := h.now
	for range 4 {
		if h.tick(); h.r.IntN(4) == 0 {
			h.untick()
		}
	}
	h.untickAll()
	if h.now.stored != was.stored || h.now.list != was.list {
		h.fail("everything unticked is not as it began: list %s\nstored\n%s", was.list, was.stored)
	}
}

// anything lets one thing happen.
func (h *randomHome) anything() {
	h.t.Helper()
	switch n := h.r.IntN(20); {
	case n < 5:
		h.tick()
	case n < 7:
		h.untick()
	case n < 10:
		name, text := h.one(randomNames), h.one(slices.Sorted(maps.Keys(randomAmounts)))
		kind, _ := meant(name, text)
		h.send("shop.add", kind+":"+amount.Key(name), map[string]any{"name": name, "amount": text,
			"list": h.one([]string{"", "", ListMarket, ListDelivery})})
	case n < 11:
		if rows := slices.Sorted(maps.Keys(h.now.shop)); len(rows) > 0 {
			row := h.one(rows)
			h.send("shop.remove", row, map[string]any{"row": row})
		}
	case n < 14:
		h.plan()
	case n < 19:
		h.tidyKitchen()
	default:
		h.renameTicked()
		h.pass(1 + h.r.IntN(2))
	}
}

// plan changes a meal, a dish or who eats.
func (h *randomHome) plan() {
	h.t.Helper()
	dish, day := h.r.IntN(len(randomDishes)), h.today+h.r.IntN(4)
	switch n := h.r.IntN(8); {
	case n == 0 && h.members < 3:
		h.trail = append(h.trail, "join")
		h.join()
	case n < 3:
		h.trail = append(h.trail, fmt.Sprint("cook ", randomDishes[dish].name, " the other way"))
		h.cook(dish, 1-h.version[dish])
	case n < 6 && len(h.meals[day]) < 3:
		h.trail = append(h.trail, fmt.Sprintf("plan %s in %d days", randomDishes[dish].name, day-h.today))
		h.meals[day] = append(h.meals[day], dish)
		h.meal(day, randomDishes[dish].name)
	default:
		h.trail = append(h.trail, fmt.Sprintf("unplan day %d", day-h.today))
		delete(h.meals, day)
		h.exec("DELETE FROM meal WHERE date = ?", addDays("2030-03-13", day))
	}
	h.check("plan", "")
}

// renameTicked gives some of what ticks made plenty another name, so that a day passes over food
// that is no longer its row's.
func (h *randomHome) renameTicked() {
	h.t.Helper()
	for _, id := range slices.Sorted(maps.Keys(h.now.items)) {
		if i := h.now.items[id]; strings.HasPrefix(id, "item-") && !i.removed && len(i.ticked) > 0 && h.r.IntN(2) == 0 {
			h.send("kitchen.update", "", map[string]any{"id": id, "name": h.one(randomNames)})
		}
	}
}

func (h *randomHome) pass(days int) {
	h.t.Helper()
	h.trail = append(h.trail, fmt.Sprintf("%d days pass", days))
	h.clock = h.clock.AddDate(0, 0, days)
	was, before := h.now, h.today
	h.today += days
	h.check("wait", "")
	h.checkEaten(before, was)
}

// checkEaten sees that days passing took what their meals needed from what is counted, as far as
// there was any, and nothing else from the kitchen.
func (h *randomHome) checkEaten(before int, was scene) {
	h.t.Helper()
	type held struct{ was, now int64 }
	sums := map[string]held{}
	for id, i := range was.items {
		n := h.now.items[id]
		if i.kind == KindLevel || i.removed {
			n.ticked = maps.Clone(n.ticked)
			for row, bought := range i.ticked {
				if !i.removed && strings.HasSuffix(row, ":"+amount.Key(i.name)) {
					sums[row] = held{sums[row].was + bought, sums[row].now + n.ticked[row]}
					n.ticked[row] = bought
				}
			}
			if fmt.Sprint(n) != fmt.Sprint(i) {
				h.fail("a passed day changed %v to %v", i, n)
			}
			continue
		}
		row := kindOfUnit[i.unit] + ":" + amount.Key(i.name)
		sums[row] = held{sums[row].was + i.amount, sums[row].now + n.amount}
	}
	today := h.today
	for row, sum := range sums {
		cut := strings.LastIndex(row, ":")
		h.today = before
		eaten := h.need(row[:cut], row[cut+1:])
		h.today = today
		eaten -= h.need(row[:cut], row[cut+1:])
		// Needs are rounded to a hundredth, and traces under one are dropped.
		if want := max(sum.was-eaten, 0); sum.now < want-50 || sum.now > want+50 {
			h.fail("passed days left %d of %s, not %d", sum.now, row, want)
		}
	}
}

// tidyKitchen is a person seeing to the kitchen by hand.
func (h *randomHome) tidyKitchen() {
	h.t.Helper()
	name := h.one(randomNames)
	units := []string{"", "g", "kg", "ml", "l", "scoops", "cups", "packs", "grams", "litre", "large"}
	level := h.one([]string{LevelNone, LevelLittle, LevelSome, LevelPlenty})
	ids := slices.Sorted(maps.Keys(h.now.items))
	for _, id := range ids {
		if i := h.now.items[id]; strings.HasPrefix(id, "item-") && len(i.ticked) > 0 && h.r.IntN(4) == 0 {
			h.send("kitchen.create", "", map[string]any{"id": fmt.Sprint("item-", len(h.trail)), "name": i.name, "place": PlacePantry,
				"kind": KindCount, "amount": 100, "unit": h.one([]string{"g", "ml", "packs"})})
			return
		}
	}
	if len(ids) < 3 || h.r.IntN(12) == 0 {
		args := map[string]any{"id": fmt.Sprint("item-", len(h.trail)), "name": name, "place": h.one([]string{PlaceFridge, PlacePantry})}
		if h.r.IntN(3) == 0 {
			args["kind"], args["level"] = KindLevel, level
		} else {
			args["kind"], args["amount"], args["unit"] = KindCount, []int{0, 1, 100}[h.r.IntN(3)], h.one(units)
		}
		h.send("kitchen.create", "", args)
		return
	}
	// The random ids of what ticks made would make every run another one.
	slices.SortFunc(ids, func(a, b string) int {
		return strings.Compare(fmt.Sprint(h.now.items[a]), fmt.Sprint(h.now.items[b]))
	})
	id := h.one(ids)
	i := h.now.items[id]
	per, _ := perUnit(i.unit)
	held := json.Number(strconv.FormatFloat(float64(i.amount)/float64(per), 'f', -1, 64))
	set := func(args map[string]any) {
		args["id"] = id
		h.send("kitchen.update", "", args)
	}
	switch n := h.r.IntN(10); {
	case i.removed || n == 0:
		verb := "kitchen.remove"
		if i.removed {
			verb = "kitchen.restore"
		}
		h.send(verb, "", map[string]any{"id": id})
	case n == 1:
		set(map[string]any{"name": name})
	case n == 2 && i.kind == KindCount:
		set(map[string]any{"kind": KindLevel, "level": level})
	case n == 2:
		set(map[string]any{"kind": KindCount, "amount": 300, "unit": h.one(units)})
	case i.kind == KindLevel:
		set(map[string]any{"level": level})
	case n < 5:
		set(map[string]any{"amount": []int{0, 1, 2, 800}[h.r.IntN(4)], "was": held, "wasUnit": i.unit})
	case n < 6:
		set(map[string]any{"unit": h.one(units)})
	default:
		h.send("kitchen.step", "", map[string]any{"id": id, "was": 1, "now": h.r.IntN(3)})
	}
}
