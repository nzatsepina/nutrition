package planner

import (
	"math"
	"slices"
)

// Totals are what one portion of each of a day's meals holds together.
type Totals struct {
	Meals   int     `json:"meals"`
	Kcal    float64 `json:"kcal"`
	Protein float64 `json:"protein"`
	Fibre   float64 `json:"fibre"`
	Fat     float64 `json:"fat"`
	Carb    float64 `json:"carb"`
	// Missing is true when a meal's dish lacks a figure, which then adds nothing.
	Missing bool `json:"missing"`
}

// DayTotals adds up a date of the snapshot, rounding each meal's figures as the screens do.
func DayTotals(s Snapshot, date string) Totals {
	var sum Totals
	add := func(to, v *float64) {
		if v == nil {
			sum.Missing = true
		} else {
			*to += math.Round(*v)
		}
	}
	for _, day := range s.Days {
		if day.Date != date {
			continue
		}
		for _, m := range day.Meals {
			i := slices.IndexFunc(s.Dishes, func(d Dish) bool { return d.ID == m.Dish })
			if i < 0 {
				continue
			}
			d := s.Dishes[i]
			sum.Meals++
			add(&sum.Kcal, d.Kcal)
			add(&sum.Protein, d.Protein)
			add(&sum.Fibre, d.Fibre)
			add(&sum.Fat, d.Fat)
			add(&sum.Carb, d.Carb)
		}
	}
	return sum
}
