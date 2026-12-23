package mcpserver

import (
	"bytes"
	"context"
	"encoding/json"

	"github.com/nzatsepina/nutrition/internal/planner"
)

// changed is how every change answers.
type changed struct {
	Before any    `json:"before"`
	After  any    `json:"after"`
	Note   string `json:"note,omitempty"`
}

// answer tells what a change found and left, with the note when the two are the same.
func answer(r planner.Result, note string) (any, error) {
	before, err := json.Marshal(r.Before)
	if err != nil {
		return nil, err
	}
	after, err := json.Marshal(r.After)
	if err != nil {
		return nil, err
	}
	out := changed{Before: r.Before, After: r.After}
	if bytes.Equal(before, after) {
		out.Note = note
	}
	return out, nil
}

// forward makes a tool's arguments, held to its schema, the command's.
func forward[In any](h *household, kind, unchanged, invalid string) func(context.Context, In, json.RawMessage) (any, error) {
	return func(ctx context.Context, _ In, raw json.RawMessage) (any, error) {
		r, err := h.do(ctx, kind, raw)
		if err != nil {
			return nil, otherwise(err, planner.Invalid, invalid)
		}
		return answer(r, unchanged)
	}
}

// onRow is forward for a change to a shopping row, which may have left the list meanwhile.
func onRow[In any](h *household, kind, invalid string) func(context.Context, In, json.RawMessage) (any, error) {
	return func(ctx context.Context, _ In, raw json.RawMessage) (any, error) {
		r, err := h.do(ctx, kind, raw)
		if err != nil {
			return nil, otherwise(err, planner.Invalid, invalid)
		}
		if r.Before == nil {
			return answer(r, "Nothing changed: the list has no such row. Read it again.")
		}
		return answer(r, "Nothing changed: the row was already so.")
	}
}

type dishFields struct {
	OneLine     string             `json:"oneLine,omitempty" jsonschema:"a short line about the dish, at most 200 characters"`
	Serves      *int               `json:"serves,omitempty" jsonschema:"how many portions the ingredients make, 1 to 100"`
	CookMin     *int               `json:"cookMin,omitempty" jsonschema:"minutes to cook"`
	Kcal        *float64           `json:"kcal,omitempty" jsonschema:"energy of one portion in kcal"`
	Protein     *float64           `json:"protein,omitempty" jsonschema:"protein in one portion, g"`
	Fibre       *float64           `json:"fibre,omitempty" jsonschema:"fibre in one portion, g"`
	Fat         *float64           `json:"fat,omitempty" jsonschema:"fat in one portion, g"`
	Carb        *float64           `json:"carb,omitempty" jsonschema:"carbohydrate in one portion, g"`
	Vitamins    map[string]float64 `json:"vitamins,omitempty" jsonschema:"vitamins and minerals in one portion, as numbers under these keys, each in the unit named: vitaminA (µg), vitaminC (mg), vitaminD (µg), vitaminE (mg), vitaminK (µg), vitaminB1 (mg), vitaminB2 (mg), vitaminB3 (mg), vitaminB6 (mg), folate (µg), vitaminB12 (µg), calcium (mg), iron (mg), magnesium (mg), potassium (mg), zinc (mg), selenium (µg), iodine (µg), sodium (mg), biotin (µg), pantothenicAcid (mg), phosphorus (mg), copper (mg), manganese (mg), chromium (µg), molybdenum (µg), omega3 (mg), the last being EPA and DHA"`
	Ingredients []ingredient       `json:"ingredients,omitempty" jsonschema:"all of the ingredients, in order"`
	Steps       []string           `json:"steps,omitempty" jsonschema:"how to cook it, one step each"`
	Suits       []string           `json:"suits,omitempty" jsonschema:"the meals it suits: breakfast, main, other"`
}

type ingredient struct {
	Name   string `json:"name"`
	Amount string `json:"amount,omitempty" jsonschema:"for the whole dish, such as 200 g, 1.5 l, 2 or a pinch"`
}

type newDish struct {
	Name string `json:"name" jsonschema:"at most 120 characters"`
	dishFields
}

type dishEdit struct {
	ID   string `json:"id" jsonschema:"the dish's id, from list_dishes"`
	Name string `json:"name,omitempty" jsonschema:"at most 120 characters"`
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
	Slot string `json:"slot" jsonschema:"breakfast, main or other"`
	Dish string `json:"dish" jsonschema:"a dish id"`
}

type removal struct {
	Date string `json:"date" jsonschema:"YYYY-MM-DD, from 14 days before today to 14 after"`
	Slot string `json:"slot" jsonschema:"breakfast, main or other"`
	Dish string `json:"dish" jsonschema:"the id of the dish on that meal now, which the person agreed to remove"`
}

type replacement struct {
	planned
	Replaces string `json:"replaces" jsonschema:"the id of the dish on that meal now, which the person agreed to replace"`
}

type itemFields struct {
	UseSoon *bool    `json:"useSoon,omitempty" jsonschema:"true when it should be used up first"`
	Amount  *float64 `json:"amount,omitempty" jsonschema:"for a counted item: how much there is, as a number of the unit"`
	Unit    string   `json:"unit,omitempty" jsonschema:"for a counted item: g, kg, ml, l, or empty for pieces"`
	Level   string   `json:"level,omitempty" jsonschema:"for an item kept by level: none, almost-none, little, some or plenty"`
}

type newItem struct {
	Name  string `json:"name"`
	Place string `json:"place" jsonschema:"fridge, freezer or pantry"`
	Kind  string `json:"kind" jsonschema:"count for an amount in a unit, level for how full it is"`
	itemFields
}

type itemEdit struct {
	Was     *float64 `json:"was,omitempty" jsonschema:"with amount on a counted item: the amount get_kitchen showed"`
	WasUnit *string  `json:"wasUnit,omitempty" jsonschema:"with amount on a counted item, always: the unit get_kitchen showed, empty for pieces"`
	ID      string   `json:"id" jsonschema:"the item's id, from get_kitchen"`
	Name    string   `json:"name,omitempty"`
	Place   string   `json:"place,omitempty" jsonschema:"fridge, freezer or pantry"`
	Kind    string   `json:"kind,omitempty" jsonschema:"count or level; switching starts the amount or level afresh"`
	itemFields
}

const (
	dishLimits = "A dish needs a name of at most 120 characters; portions are 1 to 100, minutes 0 to 10000, figures 0 to 1000000, " +
		"and suits holds only breakfast, main and other."
	mealLimits = "Meals can be changed from 14 days before today to 14 after, written YYYY-MM-DD, on breakfast, main or other."
	itemLimits = "A kitchen item needs a name, a place (fridge, freezer or pantry) and a kind: count, with an amount of 0 or more " +
		"and a unit such as g, kg, ml, l or none for pieces, or level, one of none, almost-none, little, some, plenty. " +
		"A new amount of a counted item also needs wasUnit."
)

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
	return answer(r, "Nothing changed: that meal was already so.")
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
		forward[newDish](h, "claude.dish.create", "", dishLimits))
	add(h, "edit_dish", changing(true, true), "Change a saved dish. A field left out stays as it is and a field given as null is cleared; "+
		"ingredients, steps, suits and vitamins are replaced whole. Figures you change are marked as estimates.",
		forward[dishEdit](h, "claude.dish.update", "Nothing changed: the dish was already so.", dishLimits))
	add(h, "remove_dish", changing(true, true), "Remove a saved dish. Meals that already have it keep it. Ask the person first.",
		forward[byID](h, "dish.remove", "Nothing changed: the dish was already removed.", messages[planner.Invalid]))

	add(h, "put_meal", changing(false, true), "Put a dish on an empty meal. Where a dish is planned already this is refused and says which.",
		func(ctx context.Context, in planned, _ json.RawMessage) (any, error) {
			return h.putMeal(ctx, in.Date, in.Slot, in.Dish, "",
				"A dish is already planned there, given here. Ask the person before replacing it, then use replace_meal.")
		})
	add(h, "replace_meal", changing(true, true), "Put another dish on a planned meal. Ask the person first.",
		func(ctx context.Context, in replacement, _ json.RawMessage) (any, error) {
			return h.putMeal(ctx, in.Date, in.Slot, in.Dish, in.Replaces,
				"Another dish is planned there, given here. Ask the person before replacing it.")
		})
	add(h, "remove_meal", changing(true, true), "Take the dish off a planned meal. Ask the person first.",
		func(ctx context.Context, in removal, _ json.RawMessage) (any, error) {
			return h.putMeal(ctx, in.Date, in.Slot, "", in.Dish,
				"Another dish is planned there, given here. Ask the person before removing it.")
		})
	add(h, "fill_empty_days", changing(false, true), "Give a breakfast, a main and an other from the saved dishes to each of these days "+
		"that has no meal at all. A day with any meal is left as it is, and a meal no dish suits stays empty.",
		forward[struct {
			Dates []string `json:"dates" jsonschema:"each YYYY-MM-DD, from 14 days before today to 14 after"`
		}](h, "plan.fill", "Nothing was filled: every one of those days already has a meal.", mealLimits))

	const itemRules = "A name has at most 100 characters and an amount 50; a number must be above 0; list is market, delivery or topup."
	add(h, "add_shopping_item", changing(true, true), "Add something to the shopping list by hand. It sets what was added by hand for "+
		"that item, replacing an earlier addition, and shows as one row with what planned meals need of it.",
		forward[struct {
			Name   string `json:"name"`
			Amount string `json:"amount,omitempty" jsonschema:"such as 500 g, 2 l, 3 or a bunch"`
			List   string `json:"list,omitempty" jsonschema:"market, delivery or topup; left out, the app chooses"`
		}](h, "shop.add", "Nothing changed: it was already on the list like that.", itemRules))
	add(h, "tick_shopping_item", changing(false, false), "Tick a row as bought, which puts it in the kitchen.",
		onRow[struct {
			Row    string `json:"row" jsonschema:"the row id from get_shopping_list"`
			Amount string `json:"amount,omitempty" jsonschema:"the amount bought with its unit, such as 500 g: the row's own unless less was bought; needed when the row has a number"`
		}](h, "shop.tick", "Give the amount bought with the row's unit, as get_shopping_list shows it."))
	add(h, "untick_shopping_item", changing(true, true), "Undo a tick, which takes what it added out of the kitchen again.",
		onRow[byRow](h, "shop.untick", messages[planner.Invalid]))
	add(h, "remove_shopping_item", changing(true, true), "Remove what was added to the list by hand. What planned meals need stays. Ask the person first.",
		onRow[byRow](h, "shop.remove", messages[planner.Invalid]))
	add(h, "move_shopping_item", changing(true, true), "Move a row to another of the three shopping lists. The app remembers that list for the item's name.",
		func(ctx context.Context, in struct {
			Row  string `json:"row" jsonschema:"the row id from get_shopping_list"`
			List string `json:"list" jsonschema:"market, delivery or topup"`
		}, raw json.RawMessage) (any, error) {
			out, err := onRow[any](h, "shop.move", "list is market, delivery or topup.")(ctx, in, raw)
			return out, otherwise(err, planner.NotFound, "The list has no such row. Read it again.")
		})

	const kept = "The item is no longer what this change was made for: read the kitchen again. " +
		"To switch an item between level and count, give kind as well."
	add(h, "add_kitchen_item", changing(false, false), "Add something to the kitchen.",
		forward[newItem](h, "kitchen.create", "", itemLimits))
	add(h, "change_kitchen_item", changing(true, true), "Change a kitchen item. What is left out stays as it is; an amount given is the new total, not a change to it.",
		func(ctx context.Context, in itemEdit, raw json.RawMessage) (any, error) {
			out, err := forward[itemEdit](h, "kitchen.update", "Nothing changed: the item was already so.", itemLimits)(ctx, in, raw)
			return out, otherwise(err, planner.Changed, kept)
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
			return answer(r, "Nothing changed: the mark was already so.")
		})
}
