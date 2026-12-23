package planner

import "context"

var kitchenCommands = map[string]command{}

func kitchenSnapshot(_ context.Context, _ *transaction, s *Snapshot) error {
	s.Kitchen = []KitchenItem{}
	return nil
}
