package planner

import "context"

var supplementCommands = map[string]command{}

func supplementSnapshot(_ context.Context, _ *transaction, s *Snapshot) error {
	s.Supplements = []Supplement{}
	return nil
}
