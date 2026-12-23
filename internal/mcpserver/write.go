package mcpserver

import (
	"cmp"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"maps"
	"slices"
	"strconv"
	"strings"

	"github.com/nzatsepina/nutrition/internal/amount"
	"github.com/nzatsepina/nutrition/internal/planner"
)

// changed is how every change answers.
type changed struct {
	Before any    `json:"before"`
	After  any    `json:"after"`
	Note   string `json:"note,omitempty"`
}

// answer tells what a change found and left, with the note when it changed nothing.
func answer(r planner.Result, note string) changed {
	out := changed{Before: r.Before, After: r.After}
	if !r.Changed {
		out.Note = note
	}
	return out
}

// forward makes a tool's arguments, held to its schema, the command's.
func forward[In any](h *household, kind, unchanged, invalid string) func(context.Context, In, json.RawMessage) (any, error) {
	return func(ctx context.Context, _ In, raw json.RawMessage) (any, error) {
		r, err := h.do(ctx, kind, raw)
		if err != nil {
			return nil, otherwise(err, planner.Invalid, invalid)
		}
		return answer(r, unchanged), nil
	}
}

// onRow is forward for a change to a shopping row, which may have left the list meanwhile.
func onRow[In any](h *household, kind, invalid string) func(context.Context, In, json.RawMessage) (any, error) {
	return func(ctx context.Context, _ In, raw json.RawMessage) (any, error) {
		r, err := h.do(ctx, kind, raw)
		if err != nil {
			return nil, otherwise(err, planner.Invalid, invalid)
		}
		return rowAnswer(r), nil
	}
}

func rowAnswer(r planner.Result) changed {
	if r.Before == nil {
		return answer(r, "Nothing changed: the list has no such row. Read it again.")
	}
	return answer(r, "Nothing changed: the row was already so.")
}

type dishFields struct {
	OneLine     *string             `json:"oneLine,omitempty" jsonschema:"a short line about the dish, at most 200 characters"`
	Serves      *int                `json:"serves,omitempty" jsonschema:"how many portions the ingredients make, 1 to 100"`
	CookMin     *int                `json:"cookMin,omitempty" jsonschema:"minutes to cook"`
	Kcal        *float64            `json:"kcal,omitempty" jsonschema:"energy of one portion in kcal"`
	Protein     *float64            `json:"protein,omitempty" jsonschema:"protein in one portion, g"`
	Fibre       *float64            `json:"fibre,omitempty" jsonschema:"fibre in one portion, g"`
	Fat         *float64            `json:"fat,omitempty" jsonschema:"fat in one portion, g"`
	Carb        *float64            `json:"carb,omitempty" jsonschema:"carbohydrate in one portion, g"`
	Vitamins    *map[string]float64 `json:"vitamins,omitempty" jsonschema:"vitamins and minerals in one portion, as numbers under these keys, each in the unit named: vitaminA (µg), vitaminC (mg), vitaminD (µg), vitaminE (mg), vitaminK (µg), vitaminB1 (mg), vitaminB2 (mg), vitaminB3 (mg), vitaminB6 (mg), folate (µg), vitaminB12 (µg), calcium (mg), iron (mg), magnesium (mg), potassium (mg), zinc (mg), selenium (µg), iodine (µg), sodium (mg), biotin (µg), pantothenicAcid (mg), phosphorus (mg), copper (mg), manganese (mg), chromium (µg), molybdenum (µg), omega3 (mg), the last being EPA and DHA"`
	Ingredients []ingredient        `json:"ingredients,omitempty" jsonschema:"all of the ingredients, in order"`
	Steps       []string            `json:"steps,omitempty" jsonschema:"how to cook it, one step each"`
	Suits       []string            `json:"suits,omitempty" jsonschema:"the meals it suits: breakfast, main, other; with none it is used for any meal; main is the evening meal on weekdays and the midday meal at weekends, other the reverse"`
}

type ingredient struct {
	Name   string `json:"name"`
	Amount string `json:"amount,omitempty" jsonschema:"for the whole dish, in g, ml or a count wherever one can be given, such as 200 g, 1.5 l or 2; the cook's measure may follow in brackets, as in 300 g (2 cups), never come first"`
}

type newDish struct {
	Name string `json:"name" jsonschema:"at most 120 characters"`
	dishFields
}

type dishEdit struct {
	ID   string  `json:"id" jsonschema:"the dish's id, from list_dishes"`
	Name *string `json:"name,omitempty" jsonschema:"at most 120 characters"`
	// Which fields it must hold depends on what else is sent; the planner holds each to its type.
	Was map[string]any `json:"was,omitempty" jsonschema:"for every other field you send, id apart, what get_dish showed for it: null where it showed null, [] or {} where it showed that"`
	dishFields
}

type byID struct {
	ID string `json:"id" jsonschema:"the id from the list"`
}

type byRow struct {
	Row string `json:"row" jsonschema:"the row id from get_shopping_list"`
}

type planned struct {
	Date string `json:"date" jsonschema:"YYYY-MM-DD, from 14 days before today to 14 after"`
	Slot string `json:"slot" jsonschema:"breakfast, main or other: main is the evening meal on weekdays and the midday meal at weekends, other the reverse"`
	Dish string `json:"dish" jsonschema:"a dish id"`
}

type removal struct {
	Date string `json:"date" jsonschema:"YYYY-MM-DD, from 14 days before today to 14 after"`
	Slot string `json:"slot" jsonschema:"breakfast, main or other: main is the evening meal on weekdays and the midday meal at weekends, other the reverse"`
	Dish string `json:"dish" jsonschema:"the id of the dish on that meal now, which the person agreed to remove"`
}

type replacement struct {
	planned
	Replaces string `json:"replaces" jsonschema:"the id of the dish on that meal now, which the person agreed to replace"`
}

type itemFields struct {
	UseSoon *bool    `json:"useSoon,omitempty" jsonschema:"true when it should be used up first"`
	Amount  *float64 `json:"amount,omitempty" jsonschema:"for a counted item: how much there is, as a number of the unit"`
	Unit    *string  `json:"unit,omitempty" jsonschema:"for a counted item: g, kg, ml, l, or empty for pieces; cups and spoons of common foods are kept as g or ml"`
	Level   string   `json:"level,omitempty" jsonschema:"for an item kept by level: none, almost-none, little, some or plenty"`
}

type newItem struct {
	Name  string `json:"name"`
	Place string `json:"place" jsonschema:"fridge, freezer or pantry"`
	Kind  string `json:"kind" jsonschema:"count for an amount in a unit, level for how full it is"`
	itemFields
}

type itemEdit struct {
	Was      *float64 `json:"was,omitempty" jsonschema:"for a counted item whose amount, unit or kind you change: the amount get_kitchen showed"`
	WasUnit  *string  `json:"wasUnit,omitempty" jsonschema:"with was: the unit get_kitchen showed, empty for pieces"`
	WasLevel *string  `json:"wasLevel,omitempty" jsonschema:"for an item kept by level whose level or kind you change: the level get_kitchen showed"`
	ID       string   `json:"id" jsonschema:"the item's id, from get_kitchen"`
	Name     string   `json:"name,omitempty"`
	Place    string   `json:"place,omitempty" jsonschema:"fridge, freezer or pantry"`
	Kind     string   `json:"kind,omitempty" jsonschema:"count or level; switching starts the amount or level afresh"`
	itemFields
}

const (
	dishLimits = "A dish needs a name of at most 120 characters; portions are 1 to 100, minutes 0 to 10000, figures 0 to 1000000, " +
		"and suits holds only breakfast, main and other."
	mealLimits = "Meals can be changed from 14 days before today to 14 after, written YYYY-MM-DD, on breakfast, main or other."
	fillLimits = "Only today and the 14 days after it can be filled, written YYYY-MM-DD: a day that has passed is not. Nothing was filled."
	itemLimits = "A kitchen item needs a name, a place (fridge, freezer or pantry) and a kind: count, with an amount of 0 or more " +
		"and a unit such as g, kg, ml, l or none for pieces, or level, one of none, almost-none, little, some, plenty. " +
		"A new amount, unit, level or kind also needs what was read: was and wasUnit, or wasLevel."
)

// nutrients are the vitamins and minerals the screens count.
var nutrients = strings.Fields("vitaminA vitaminC vitaminD vitaminE vitaminK vitaminB1 vitaminB2 vitaminB3 vitaminB6 " +
	"folate vitaminB12 calcium iron magnesium potassium zinc selenium iodine sodium biotin pantothenicAcid phosphorus " +
	"copper manganese chromium molybdenum omega3")

func counted(vitamins *map[string]float64) error {
	if vitamins == nil {
		return nil
	}
	for _, key := range slices.Sorted(maps.Keys(*vitamins)) {
		if !slices.Contains(nutrients, key) {
			return refuse(planner.Invalid, fmt.Sprintf("The app does not count %q. The keys of vitamins are %s.",
				key, strings.Join(nutrients, ", ")))
		}
	}
	return nil
}

// readFirst refuses a field replaced without what it held, or what one held without a new one.
func readFirst(raw json.RawMessage) error {
	var sent map[string]json.RawMessage
	var a struct {
		Was map[string]json.RawMessage `json:"was"`
	}
	if err := errors.Join(json.Unmarshal(raw, &sent), json.Unmarshal(raw, &a)); err != nil {
		return err
	}
	delete(sent, "id")
	delete(sent, "was")
	both := maps.Clone(sent)
	maps.Copy(both, a.Was)
	for _, name := range slices.Sorted(maps.Keys(both)) {
		_, now := sent[name]
		if _, was := a.Was[name]; now != was {
			return refuse(planner.Invalid, fmt.Sprintf("Give %[1]s and was.%[1]s together: the new value, and the one "+
				"get_dish showed, null or empty if it had none.", name))
		}
	}
	return nil
}

// dishTaken refuses an edit of a dish that is not as it was read, giving it as it is.
func (h *household) dishTaken(ctx context.Context, id string) error {
	v, err := h.view(ctx)
	if err != nil {
		return err
	}
	out := &refusal{Code: planner.Changed, Message: "Nothing was saved: the dish is not what was holds, because somebody " +
		"changed it or a value was not copied exactly. It is given here as it is now. Tell the person what differs, and if " +
		"the change should still be made send it with these values in was."}
	if d, ok := v.dish(id); ok {
		out.Dish = &d
	}
	return out
}

// saved refuses a dish that is not one the household has now. The planner takes a removed one, for
// the page to undo with.
func (h *household) saved(ctx context.Context, id string) error {
	v, err := h.view(ctx)
	if err != nil {
		return err
	}
	if d, ok := v.dish(id); !ok || d.Removed {
		return refuse(planner.NotFound, "The household has no saved dish with that id: it may have been removed. "+
			"Use an id list_dishes gives.")
	}
	return nil
}

// plan puts a dish the household has on a slot that holds was.
func (h *household) plan(ctx context.Context, in planned, was, taken string) (any, error) {
	if in.Dish == "" {
		return nil, refuse(planner.Invalid, "Give the id of a dish from list_dishes. To take a dish off a meal use remove_meal.")
	}
	if err := h.saved(ctx, in.Dish); err != nil {
		return nil, err
	}
	return h.putMeal(ctx, in.Date, in.Slot, in.Dish, was, taken)
}

// fits refuses what an item of this kind does not hold.
func fits(kind string, f itemFields) error {
	switch {
	case kind == planner.KindLevel && (f.Amount != nil || f.Unit != nil && *f.Unit != ""):
		return refuse(planner.Invalid, "An item kept by level takes level, not amount or unit. To count it, give kind count.")
	case kind == planner.KindCount && f.Level != "":
		return refuse(planner.Invalid, "A counted item takes amount and unit, not level. To keep it by level, give kind level.")
	}
	return nil
}

// fitsItem holds a change to the item as it is now, and to having been read where it says how much
// there is. The planner compares what was read.
func (h *household) fitsItem(ctx context.Context, in itemEdit) error {
	s, err := h.planner.Snapshot(ctx, h.email)
	if err != nil {
		return err
	}
	i := slices.IndexFunc(s.Kitchen, func(k planner.KitchenItem) bool { return k.ID == in.ID })
	if i < 0 {
		return nil // the planner says so
	}
	now := s.Kitchen[i].Kind
	// Read as the other kind, so somebody changed it: the planner refuses that as changed.
	if now == planner.KindCount && in.WasLevel != nil || now == planner.KindLevel && in.WasUnit != nil {
		return nil
	}
	if err := fits(cmp.Or(in.Kind, now), in.itemFields); err != nil {
		return err
	}
	replaces := in.Amount != nil || in.Unit != nil || in.Level != "" || in.Kind != ""
	if replaces && in.WasLevel == nil && (in.Was == nil || in.WasUnit == nil) {
		return refuse(planner.Invalid, "Give what get_kitchen shows for this item with the change: was and wasUnit "+
			"for a counted item, wasLevel for one kept by level.")
	}
	return nil
}

// itemTaken refuses a change to an item that is not as it was read, saying how it is.
func (h *household) itemTaken(ctx context.Context, id string) error {
	s, err := h.planner.Snapshot(ctx, h.email)
	if err != nil {
		return err
	}
	out := &refusal{Code: planner.Changed, Message: "Nothing was changed: the item is not as you read it. Read the kitchen again."}
	for _, k := range s.Kitchen {
		if k.ID != id {
			continue
		}
		out.Message = fmt.Sprintf("Nothing was changed: %s is not as you read it. It is now %s. Tell the person, and if "+
			"the change should still be made send it with that as what you read.", k.Name, holds(k))
	}
	return out
}

// holds says how much there is of an item.
func holds(k planner.KitchenItem) string {
	if k.Level != nil {
		return "kept by level, at " + *k.Level
	}
	unit := cmp.Or(k.Unit, "pieces")
	if *k.Amount > 1 {
		unit = amount.Plural(unit)
	}
	return "counted, " + strconv.FormatFloat(*k.Amount, 'f', -1, 64) + " " + unit
}

// besides says which other items the kitchen has of a new one's name, and nothing where it has none.
func (h *household) besides(ctx context.Context, added planner.KitchenItem) string {
	s, err := h.planner.Snapshot(ctx, h.email)
	if err != nil {
		return "" // the item is saved, which an error would deny
	}
	var others []string
	for _, k := range s.Kitchen {
		if k.ID != added.ID && amount.Key(k.Name) == amount.Key(added.Name) {
			others = append(others, fmt.Sprintf("%s, %s, in the %s (id %s)", k.Name, holds(k), k.Place, k.ID))
		}
	}
	if len(others) == 0 {
		return ""
	}
	return "Added beside what the kitchen already had of that name: " + strings.Join(others, "; ") + ". Both are kept. If it is " +
		"the same food, set how much there is with change_kitchen_item and remove the other with remove_kitchen_item."
}

// elsewhere refuses an amount without a number for a name the list has with one, which the planner
// leaves alone.
func elsewhere(asked string, before any) error {
	row, ok := before.(planner.ShopRow)
	if !ok {
		return nil
	}
	shown := strings.TrimSpace(row.Amount + " " + row.Unit)
	if _, numbered := amount.Read(asked); numbered {
		return nil
	}
	if _, numbered := amount.Read(shown); !numbered {
		return nil
	}
	return refuse(planner.Exists, fmt.Sprintf("Nothing was added: %s is on the list already, %s on the %s list (row %s). "+
		"To have it on another list use move_shopping_item; to ask for more, give a number in that unit.",
		row.Name, shown, row.List, row.Row))
}

// additionOf gives what was added by hand where a change to it is refused as not read.
func additionOf(err error) (planner.Addition, bool) {
	var r *planner.Refusal
	if !errors.As(err, &r) {
		return planner.Addition{}, false
	}
	there, ok := r.With.(planner.Addition)
	return there, ok
}

// additionTaken says what was added by hand where a change to it is refused as not read.
func additionTaken(err error) error {
	there, ok := additionOf(err)
	if !ok {
		return err
	}
	shown := strings.TrimSpace(there.Row.Amount + " " + there.Row.Unit)
	return refuse(planner.Changed, fmt.Sprintf("Nothing was changed: %s has %s added by hand already, and its row (%s) asks for "+
		"%s in all. Tell the person, and if the change should still be made send it with was %q.",
		there.Row.Name, there.Amount, there.Row.Row, shown, shown))
}

// cut says when a tick took less than it was given, a row taking no more than it says to buy and one
// without a number no amount at all.
func cut(asked string, before any) string {
	row, ok := before.(planner.ShopRow)
	if !ok || row.Ticked {
		return ""
	}
	has, ok1 := amount.Read(row.Buy)
	bought, ok2 := amount.Read(asked)
	if !ok1 && ok2 {
		return "Ticked, but the row has no number, so the amount was not kept. If it matters, set what there is with change_kitchen_item."
	}
	if !ok1 || !ok2 || !amount.Comparable(has, bought) || bought.Milli <= has.Milli {
		return ""
	}
	return fmt.Sprintf("Only %s was ticked, all the row says to buy. If more was bought, set what there is with change_kitchen_item.", row.Buy)
}

// putMeal puts dish on a slot that holds was, either of them empty for no dish.
func (h *household) putMeal(ctx context.Context, date, slot, dish, was, taken string) (any, error) {
	orNull := func(s string) *string {
		if s == "" {
			return nil
		}
		return &s
	}
	r, err := h.do(ctx, "meal.put", map[string]any{"date": date, "slot": slot, "dish": orNull(dish), "was": orNull(was)})
	if err != nil {
		if refused, ok := refusalOf(err); ok && refused.Code == planner.Changed {
			return nil, h.slotTaken(ctx, date, slot, taken)
		}
		return nil, otherwise(err, planner.Invalid, mealLimits)
	}
	return answer(r, "Nothing changed: that meal was already so."), nil
}

// slotTaken refuses a change to a slot that holds something else than expected, saying what.
func (h *household) slotTaken(ctx context.Context, date, slot, message string) error {
	v, err := h.view(ctx)
	if err != nil {
		return err
	}
	out := &refusal{Code: planner.Changed, Message: "That meal is empty now. Read the day again."}
	for _, d := range v.Days {
		for _, m := range d.Meals {
			if d.Date != date || m.Slot != slot {
				continue
			}
			if dish, ok := v.dish(m.Dish); ok {
				out.Message, out.Dish = message, &dish
			}
		}
	}
	return out
}

func (h *household) writes() {
	add(h, "add_dish", changing(false, true), "Save a new dish. Give what one portion holds, as your estimate, and say which meals it suits. "+
		"A name the household already has is refused, with that dish.",
		func(ctx context.Context, in newDish, raw json.RawMessage) (any, error) {
			if err := counted(in.Vitamins); err != nil {
				return nil, err
			}
			return forward[newDish](h, "claude.dish.create", "", dishLimits)(ctx, in, raw)
		})
	add(h, "edit_dish", changing(true, true), "Change a saved dish. A field left out stays as it is and a field other than name given as null is cleared; "+
		"ingredients, steps, suits and vitamins are replaced whole. Read the dish with get_dish first and give in was what it "+
		"showed for each field you send. Figures you give are marked as estimates.",
		func(ctx context.Context, in dishEdit, raw json.RawMessage) (any, error) {
			if err := cmp.Or(counted(in.Vitamins), readFirst(raw), h.saved(ctx, in.ID)); err != nil {
				return nil, err
			}
			out, err := forward[dishEdit](h, "claude.dish.update", "Nothing changed: the dish was already so.", dishLimits)(ctx, in, raw)
			if refused, ok := refusalOf(err); ok && refused.Code == planner.Changed {
				return nil, h.dishTaken(ctx, in.ID)
			}
			return out, err
		})
	add(h, "remove_dish", changing(true, true), "Remove a saved dish. Meals that already have it keep it. Ask the person first.",
		forward[byID](h, "dish.remove", "Nothing changed: the dish was already removed.", messages[planner.Invalid]))

	add(h, "put_meal", changing(false, true), "Put a dish on an empty meal. Where a dish is planned already this is refused and says which.",
		func(ctx context.Context, in planned, _ json.RawMessage) (any, error) {
			return h.plan(ctx, in, "",
				"A dish is already planned there, given here. Ask the person before replacing it, then use replace_meal.")
		})
	add(h, "replace_meal", changing(true, true), "Put another dish on a planned meal. Ask the person first.",
		func(ctx context.Context, in replacement, _ json.RawMessage) (any, error) {
			return h.plan(ctx, in.planned, in.Replaces,
				"Another dish is planned there, given here. Ask the person before replacing it.")
		})
	add(h, "remove_meal", changing(true, true), "Take the dish off a planned meal. Ask the person first.",
		func(ctx context.Context, in removal, _ json.RawMessage) (any, error) {
			return h.putMeal(ctx, in.Date, in.Slot, "", in.Dish,
				"Another dish is planned there, given here. Ask the person before removing it.")
		})
	add(h, "fill_empty_days", changing(false, true), "Give a breakfast, a main and an other from the saved dishes to each of these days "+
		"that has no meal at all: today or later, as a day that has passed is refused. A day with any meal is left as it is, and a meal no dish suits stays empty.",
		forward[struct {
			Dates []string `json:"dates" jsonschema:"each YYYY-MM-DD, from today to 14 days after"`
		}](h, "plan.fill", "Nothing was filled: every one of those days already has a meal.", fillLimits))

	const itemRules = "A name has at most 100 characters and an amount 50; a number must be above 0; list is market, delivery or topup."
	add(h, "add_shopping_item", changing(true, true), "Add something to the shopping list by hand. It sets what was added by hand for "+
		"that item, and shows as one row with what planned meals need of it. An earlier addition of another amount is replaced "+
		"only when was gives the row's amount as it was read.",
		func(ctx context.Context, in struct {
			Name   string `json:"name"`
			Amount string `json:"amount,omitempty" jsonschema:"such as 500 g, 2 l, 3 or a bunch"`
			List   string `json:"list,omitempty" jsonschema:"market, delivery or topup; left out, the app chooses"`
			Was    string `json:"was,omitempty" jsonschema:"to replace an addition: the row's amount and unit as get_shopping_list showed them, such as 500 g"`
		}, _ json.RawMessage) (any, error) {
			r, err := h.do(ctx, "shop.add", map[string]any{"name": in.Name, "amount": in.Amount, "list": in.List, "was": in.Was})
			if err != nil {
				return nil, otherwise(additionTaken(err), planner.Invalid, itemRules)
			}
			if err := elsewhere(in.Amount, r.Before); err != nil {
				return nil, err
			}
			return answer(r, "Nothing changed: it was already on the list like that."), nil
		})
	add(h, "tick_shopping_item", changing(false, false), "Tick a row as bought, which puts it in the kitchen.",
		func(ctx context.Context, in struct {
			Row    string `json:"row" jsonschema:"the row id from get_shopping_list"`
			Amount string `json:"amount,omitempty" jsonschema:"the amount bought with its unit, such as 500 g: the row's buy unless less was bought; needed when the row has a number"`
		}, raw json.RawMessage) (any, error) {
			out, err := onRow[any](h, "shop.tick", "Give the amount bought, as the row's buy in get_shopping_list shows it.")(ctx, in, raw)
			if done, ok := out.(changed); ok {
				done.Note = cmp.Or(done.Note, cut(in.Amount, done.Before))
				return done, err
			}
			return out, err
		})
	add(h, "untick_shopping_item", changing(true, true), "Undo a tick, which takes what it added out of the kitchen again.",
		func(ctx context.Context, in byRow, _ json.RawMessage) (any, error) {
			r, err := h.do(ctx, "shop.untick", in)
			if err != nil {
				return nil, err
			}
			done := rowAnswer(r)
			if r.KitchenKept {
				done.Note = "Unticked, but the kitchen was left as it is: somebody has changed the item since it was bought. " +
					"Correct it with change_kitchen_item if it is wrong."
			}
			return done, nil
		})
	add(h, "remove_shopping_item", changing(true, true), "Remove what was added to the list by hand. What planned meals need stays. "+
		"For an item added with an amount give was, the row's amount and unit as you read them. Ask the person first.",
		func(ctx context.Context, in struct {
			byRow
			Was string `json:"was,omitempty" jsonschema:"needed for an item added with an amount: the row's amount and unit as get_shopping_list showed them, such as 500 g"`
		}, _ json.RawMessage) (any, error) {
			r, err := h.do(ctx, "shop.remove", map[string]any{"row": in.Row, "was": in.Was})
			if there, ok := additionOf(err); ok && in.Was == "" {
				shown := strings.TrimSpace(there.Row.Amount + " " + there.Row.Unit)
				return nil, refuse(planner.Invalid, fmt.Sprintf("Nothing was removed: give was, the row's amount and unit as "+
					"get_shopping_list shows them. For %s that is was %q, of which %s was added by hand.", there.Row.Name, shown, there.Amount))
			}
			if err != nil {
				return nil, additionTaken(err)
			}
			return rowAnswer(r), nil
		})
	add(h, "move_shopping_item", changing(true, true), "Move a row to another of the three shopping lists. The app remembers that list for the item's name.",
		func(ctx context.Context, in struct {
			Row  string `json:"row" jsonschema:"the row id from get_shopping_list"`
			List string `json:"list" jsonschema:"market, delivery or topup"`
		}, raw json.RawMessage) (any, error) {
			out, err := onRow[any](h, "shop.move", "list is market, delivery or topup.")(ctx, in, raw)
			return out, otherwise(err, planner.NotFound, "The list has no such row. Read it again.")
		})

	add(h, "add_kitchen_item", changing(false, false), "Add something the kitchen does not have yet. For more or less of what it has, "+
		"use change_kitchen_item.",
		func(ctx context.Context, in newItem, raw json.RawMessage) (any, error) {
			if err := fits(in.Kind, in.itemFields); err != nil {
				return nil, err
			}
			r, err := h.do(ctx, "kitchen.create", raw)
			if err != nil {
				return nil, otherwise(err, planner.Invalid, itemLimits)
			}
			out := changed{Before: r.Before, After: r.After}
			if added, ok := r.After.(planner.KitchenItem); ok {
				out.Note = h.besides(ctx, added)
			}
			return out, nil
		})
	add(h, "change_kitchen_item", changing(true, true), "Change a kitchen item. What is left out stays as it is; an amount given is the new total, not a change to it. "+
		"To change the amount, unit, level or kind, give what get_kitchen showed: was and wasUnit for a counted item, "+
		"wasLevel for one kept by level.",
		func(ctx context.Context, in itemEdit, raw json.RawMessage) (any, error) {
			if err := h.fitsItem(ctx, in); err != nil {
				return nil, err
			}
			out, err := forward[itemEdit](h, "kitchen.update", "Nothing changed: the item was already so.", itemLimits)(ctx, in, raw)
			if refused, ok := refusalOf(err); ok && refused.Code == planner.Changed {
				return nil, h.itemTaken(ctx, in.ID)
			}
			return out, err
		})
	add(h, "remove_kitchen_item", changing(true, true), "Remove something from the kitchen. Ask the person first.",
		forward[byID](h, "kitchen.remove", "Nothing changed: the item was already removed.", messages[planner.Invalid]))

	add(h, "set_taste", changing(true, true), "Set what the signed-in person thinks of a dish. Never keeps it out of filled days for the whole household.",
		func(ctx context.Context, in struct {
			Dish string `json:"dish" jsonschema:"a dish id"`
			Mark string `json:"mark" jsonschema:"love, fine, never, or clear to take the mark away"`
		}, _ json.RawMessage) (any, error) {
			mark := &in.Mark
			if in.Mark == "clear" {
				mark = nil
			}
			r, err := h.do(ctx, "taste.set", map[string]any{"dish": in.Dish, "mark": mark})
			if err != nil {
				return nil, otherwise(err, planner.Invalid, "mark is love, fine, never or clear.")
			}
			return answer(r, "Nothing changed: the mark was already so."), nil
		})
}
