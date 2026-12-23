package planner

import "context"

var shoppingCommands = map[string]command{}

func shoppingSnapshot(_ context.Context, _ *transaction, s *Snapshot) error {
	s.Lists = []List{}
	s.Shop = []ShopRow{}
	return nil
}
