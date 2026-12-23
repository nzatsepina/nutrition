package planner

import "context"

var dishCommands = map[string]command{}

func dishSnapshot(_ context.Context, _ *transaction, s *Snapshot) error {
	s.Dishes = []Dish{}
	s.Taste = []Taste{}
	return nil
}
