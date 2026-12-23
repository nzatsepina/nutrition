package planner

import "context"

var mealCommands = map[string]command{}

func mealSnapshot(_ context.Context, _ *transaction, s *Snapshot) error {
	s.Days = []Day{}
	for date := s.DaysFrom; date <= s.DaysTo; date = addDays(date, 1) {
		s.Days = append(s.Days, Day{Date: date, Meals: []Meal{}})
	}
	return nil
}
