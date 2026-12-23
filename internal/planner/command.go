package planner

import (
	"bytes"
	"context"
	"database/sql"
	"encoding/json"
	"io"
	"time"
)

// Command is one change somebody asks for. An ID seen before changes nothing, so the sender of a
// command it got no answer to sends it again with the same ID.
type Command struct {
	ID   string `json:"id"`
	Type string `json:"type"`
	// For is the id of the person the command was made for. It is empty when the caller makes it
	// for whoever is signed in as it goes.
	For  string          `json:"for"`
	Args json.RawMessage `json:"args"`
}

// Result tells what a command found and what it left. Before and After are nil for a command
// that had been done already.
type Result struct {
	Before any
	After  any
	// Changed is false when the data is as it was. Before and After may be the same and the data not.
	Changed  bool
	Revision int64
	// KitchenKept is true for an untick that left the kitchen as it was, a person having changed the
	// item since in a way that leaves nothing to take back.
	KitchenKept bool
}

// Code says why a command is refused.
type Code string

// The refusals there are. Each is final: sending the command again is no use.
const (
	Changed      Code = "changed"
	NotFound     Code = "not-found"
	NotAllowed   Code = "not-allowed"
	NotRemovable Code = "not-removable"
	NoDishes     Code = "no-dishes"
	TooLate      Code = "too-late"
	Invalid      Code = "invalid"
	Exists       Code = "exists"
	OtherPerson  Code = "other_person"
)

// Refusal is the error of a command the rules refuse. Nothing of the command is kept.
type Refusal struct {
	Code Code
	// With is what stands in the way, where the caller is to be told: the dish that exists, or the
	// Addition that was not read.
	With any
}

func (r *Refusal) Error() string { return "refused: " + string(r.Code) }

func refuse(code Code) error { return &Refusal{Code: code} }

// command carries out one type of command. An error, a Refusal included, undoes all it wrote.
type command func(ctx context.Context, t *transaction, args json.RawMessage) (change, error)

// change is what a command did. changed is false when the data is as it was.
type change struct {
	before, after any
	changed       bool
	kitchenKept   bool
}

// transaction is what a rule works in. There is one connection, so every query goes through it:
// one made on the database itself would wait for ever.
type transaction struct {
	*sql.Tx
	actor actor // empty when no person is acting
	now   time.Time
	today string // the date in the household's time zone
}

type actor struct {
	id, role string
}

// decode reads a command's arguments, refusing any it does not know: a command about the acting
// person must not be taken to be about one it names.
func decode[T any](args json.RawMessage) (T, error) {
	var v T
	d := json.NewDecoder(bytes.NewReader(args))
	d.DisallowUnknownFields()
	if err := d.Decode(&v); err != nil {
		return v, refuse(Invalid)
	}
	if _, err := d.Token(); err != io.EOF {
		return v, refuse(Invalid)
	}
	return v, nil
}
