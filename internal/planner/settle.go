package planner

import "context"

// settle takes out of the kitchen what the meals of days now past needed. It runs at the start of
// every read and write transaction, before any person is the actor, and reports whether it changed
// anything.
func settle(context.Context, *transaction) (bool, error) {
	return false, nil
}
