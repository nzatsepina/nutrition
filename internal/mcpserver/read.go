package mcpserver

import (
	"context"
	"encoding/json"
	"slices"
	"time"

	"github.com/nzatsepina/nutrition/internal/planner"
)

const dateLayout = "2006-01-02"

type none struct{}

type day struct {
	Date    string         `json:"date"`
	Weekday string         `json:"weekday"`
	Meals   []meal         `json:"meals"`
	Totals  planner.Totals `json:"totals"`
}

type meal struct {
	Slot string `json:"slot"`
	Time string `json:"time"` // morning, midday or evening
	Dish brief  `json:"dish"`
}

// timeOf says when a meal is: the main one is in the evening on weekdays and at midday at weekends.
func timeOf(slot string, date time.Time) string {
	weekend := date.Weekday() == time.Saturday || date.Weekday() == time.Sunday
	switch {
	case slot == planner.SlotBreakfast:
		return "morning"
	case weekend == (slot == planner.SlotMain):
		return "midday"
	}
	return "evening"
}

// brief is what a meal or a list of dishes says of one.
type brief struct {
	ID                 string   `json:"id"`
	Name               string   `json:"name"`
	Kcal               *float64 `json:"kcal"`
	Protein            *float64 `json:"protein"`
	Fibre              *float64 `json:"fibre"`
	Estimated          bool     `json:"estimated"`
	SomeoneMarkedNever bool     `json:"someoneMarkedNever"`
	Removed            bool     `json:"removed,omitempty"`
}

type entry struct {
	brief
	OneLine string   `json:"oneLine"`
	Suits   []string `json:"suits"`
	Serves  *int     `json:"serves"`
	CookMin *int     `json:"cookMin"`
	Fat     *float64 `json:"fat"`
	Carb    *float64 `json:"carb"`
	MyMark  string   `json:"myMark,omitempty"`
}

// view is the snapshot with what only Claude is told of it.
type view struct {
	planner.Snapshot
	never map[string]bool
}

func (h *household) view(ctx context.Context) (view, error) {
	s, err := h.planner.Snapshot(ctx, h.email)
	if err != nil {
		return view{}, err
	}
	never, err := h.planner.NeverDishes(ctx, h.email)
	return view{s, never}, err
}

func (v view) dish(id string) (planner.Dish, bool) {
	i := slices.IndexFunc(v.Dishes, func(d planner.Dish) bool { return d.ID == id })
	if i < 0 {
		return planner.Dish{}, false
	}
	return v.Dishes[i], true
}

func (v view) mark(dish string) string {
	for _, t := range v.Taste {
		if t.Dish == dish {
			return t.Mark
		}
	}
	return ""
}

func (v view) brief(d planner.Dish) brief {
	return brief{ID: d.ID, Name: d.Name, Kcal: d.Kcal, Protein: d.Protein, Fibre: d.Fibre, Estimated: d.Estimated,
		SomeoneMarkedNever: v.never[d.ID], Removed: d.Removed}
}

// day gives a date the snapshot holds.
func (v view) day(date time.Time) day {
	out := day{Date: date.Format(dateLayout), Weekday: date.Weekday().String(), Meals: []meal{}}
	for _, d := range v.Days {
		if d.Date != out.Date {
			continue
		}
		for _, m := range d.Meals {
			if dish, ok := v.dish(m.Dish); ok {
				out.Meals = append(out.Meals, meal{Slot: m.Slot, Time: timeOf(m.Slot, date), Dish: v.brief(dish)})
			}
		}
	}
	out.Totals = planner.DayTotals(v.Snapshot, out.Date)
	return out
}

// targets are the person's own, those in force.
func (v view) targets() planner.Targets {
	for _, p := range v.People {
		if p.ID == v.Me.ID {
			return p.Targets
		}
	}
	return planner.Targets{}
}

func (h *household) reads() {
	add(h, "read_week", reading(), "The meals of last week, this week or next week, as the person's week runs: each day's date and weekday, "+
		"its meals with their time of day (morning, midday or evening), dishes and totals for one portion of each, and the person's own daily targets. "+
		"These are the plan and its totals; what the person ate is read with read_eaten.",
		func(ctx context.Context, in struct {
			Week string `json:"week,omitempty" jsonschema:"which week: last, this (the default) or next"`
		}, _ json.RawMessage) (any, error) {
			offset, known := map[string]int{"last": -1, "": 0, "this": 0, "next": 1}[in.Week]
			if !known {
				return nil, refuse(planner.Invalid, "week is last, this or next.")
			}
			v, err := h.view(ctx)
			if err != nil {
				return nil, err
			}
			today, err := time.Parse(dateLayout, v.Today)
			if err != nil {
				return nil, err
			}
			first := time.Monday
			if v.Me.Settings.WeekStart == "sunday" {
				first = time.Sunday
			}
			from := today.AddDate(0, 0, offset*7-(int(today.Weekday()-first)+7)%7)
			days := []day{}
			for n := range 7 {
				days = append(days, v.day(from.AddDate(0, 0, n)))
			}
			return struct {
				Today   string          `json:"today"`
				Targets planner.Targets `json:"targets"`
				Days    []day           `json:"days"`
			}{v.Today, v.targets(), days}, nil
		})

	add(h, "read_day", reading(), "One day's meals, with their time of day, and totals, beside the person's own daily targets. "+
		"These are the plan and its totals; what the person ate is read with read_eaten.",
		func(ctx context.Context, in struct {
			Date string `json:"date" jsonschema:"YYYY-MM-DD, from 14 days before today to 14 after"`
		}, _ json.RawMessage) (any, error) {
			v, err := h.view(ctx)
			if err != nil {
				return nil, err
			}
			date, err := time.Parse(dateLayout, in.Date)
			if err != nil || in.Date < v.DaysFrom || in.Date > v.DaysTo {
				return nil, refuse(planner.Invalid, "Days can be read from "+v.DaysFrom+" to "+v.DaysTo+", written YYYY-MM-DD.")
			}
			return struct {
				day
				Today   string          `json:"today"`
				Targets planner.Targets `json:"targets"`
			}{v.day(date), v.Today, v.targets()}, nil
		})

	add(h, "list_dishes", reading(), "The household's saved dishes with their ids, what one portion holds, the meals each suits, "+
		"the person's own mark, and whether someone in the household marked it Never.",
		func(ctx context.Context, _ none, _ json.RawMessage) (any, error) {
			v, err := h.view(ctx)
			if err != nil {
				return nil, err
			}
			dishes := []entry{}
			for _, d := range v.Dishes {
				if !d.Removed {
					dishes = append(dishes, entry{brief: v.brief(d), OneLine: d.OneLine, Suits: d.Suits, Serves: d.Serves,
						CookMin: d.CookMin, Fat: d.Fat, Carb: d.Carb, MyMark: v.mark(d.ID)})
				}
			}
			return struct {
				Dishes []entry `json:"dishes"`
			}{dishes}, nil
		})

	add(h, "get_dish", reading(), "Everything about one dish: its ingredients, steps, vitamins and minerals.",
		func(ctx context.Context, in struct {
			ID string `json:"id" jsonschema:"the dish's id, from list_dishes or a meal"`
		}, _ json.RawMessage) (any, error) {
			v, err := h.view(ctx)
			if err != nil {
				return nil, err
			}
			d, ok := v.dish(in.ID)
			if !ok {
				return nil, refuse(planner.NotFound, messages[planner.NotFound])
			}
			return struct {
				planner.Dish
				MyMark             string `json:"myMark,omitempty"`
				SomeoneMarkedNever bool   `json:"someoneMarkedNever"`
			}{d, v.mark(d.ID), v.never[d.ID]}, nil
		})

	add(h, "get_shopping_list", reading(), "The shopping list: the three lists, and each row with its row id, amount, buy, list, "+
		"whether it is ticked as bought or was added by hand, and the planned meals that need it. amount and unit are what is still "+
		"missing, and on a ticked row what was bought; buy is what to buy for it, the usual pack or whole number that holds that much, "+
		"and what the person sees on the row. addedAmount is what of the amount was added by hand, null when nothing added is left to buy.",
		func(ctx context.Context, _ none, _ json.RawMessage) (any, error) {
			s, err := h.planner.Snapshot(ctx, h.email)
			if err != nil {
				return nil, err
			}
			return struct {
				Lists []planner.List    `json:"lists"`
				Rows  []planner.ShopRow `json:"rows"`
			}{s.Lists, s.Shop}, nil
		})

	add(h, "get_kitchen", reading(), "What is in the fridge, freezer and pantry: each item with its id, amount or level, "+
		"what the planned meals need of it and whether that is enough.",
		func(ctx context.Context, _ none, _ json.RawMessage) (any, error) {
			s, err := h.planner.Snapshot(ctx, h.email)
			if err != nil {
				return nil, err
			}
			return struct {
				Items []planner.KitchenItem `json:"items"`
			}{s.Kitchen}, nil
		})

	add(h, "get_household", reading(), "Who is in the household, and each person's daily targets for energy (kcal), protein and fibre (g).",
		func(ctx context.Context, _ none, _ json.RawMessage) (any, error) {
			s, err := h.planner.Snapshot(ctx, h.email)
			if err != nil {
				return nil, err
			}
			type person struct {
				Name    string          `json:"name"`
				Role    string          `json:"role"`
				You     bool            `json:"you"`
				Targets planner.Targets `json:"targets"`
			}
			people := []person{}
			for _, p := range s.People {
				people = append(people, person{p.Name, p.Role, p.ID == s.Me.ID, p.Targets})
			}
			return struct {
				People []person `json:"people"`
			}{people}, nil
		})

	add(h, "get_my_details", reading(), "The signed-in person's own details: name, body details, targets and settings. Nobody else's can be read.",
		func(ctx context.Context, _ none, _ json.RawMessage) (any, error) {
			v, err := h.view(ctx)
			if err != nil {
				return nil, err
			}
			return struct {
				Name     string           `json:"name"`
				Email    string           `json:"email"`
				Role     string           `json:"role"`
				TimeZone string           `json:"timeZone"`
				Settings planner.Settings `json:"settings"`
				// Body is null until the person has given it.
				Body    *planner.Body   `json:"body"`
				Targets planner.Targets `json:"targets"`
				// ChosenTargets are those the person set in place of the suggested ones.
				ChosenTargets planner.Targets `json:"chosenTargets"`
			}{v.Me.Name, v.Me.Email, v.Me.Role, v.Me.TimeZone, v.Me.Settings, v.Me.Body, v.targets(), v.Me.Overrides}, nil
		})
}
