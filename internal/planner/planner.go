// Package planner holds every rule of the household's data and makes every change to it.
package planner

import (
	"context"
	"crypto/rand"
	"database/sql"
	"errors"
	"fmt"
	"maps"
	"strings"
	"sync"
	"time"
)

const (
	dateLayout = "2006-01-02"
	// timeLayout has one width, so instants compare as text.
	timeLayout = "2006-01-02T15:04:05.000000000Z"

	commandsKept = 30 * 24 * time.Hour
	longestID    = 100
	daysShown    = 14 // on each side of today
)

// Each area of the rules brings its commands and its part of the snapshot.
var (
	areaCommands = merge(peopleCommands, supplementCommands, dishCommands, mealCommands, fillCommands,
		shoppingCommands, kitchenCommands, eatenCommands)

	// Dishes come after meals and records: a removed dish is sent when one of those sent names it.
	areaSnapshots = []func(context.Context, *transaction, *Snapshot) error{
		peopleSnapshot, mealSnapshot, eatenSnapshot, dishSnapshot, supplementSnapshot, shoppingSnapshot,
		kitchenSnapshot,
	}
)

func merge(areas ...map[string]command) map[string]command {
	all := map[string]command{}
	for _, area := range areas {
		for name, c := range area {
			if _, taken := all[name]; taken {
				panic("two areas have the command " + name)
			}
			all[name] = c
		}
	}
	return all
}

// Planner is safe for concurrent use. The email given to its methods is that of whoever has
// signed in; an email seen for the first time joins the household.
type Planner struct {
	db       *sql.DB
	now      func() time.Time
	commands map[string]command
	epoch    string

	mu          sync.Mutex
	subscribers map[chan int64]struct{}
}

// New takes a database opened by the store package and the clock to go by.
func New(db *sql.DB, now func() time.Time) *Planner {
	return &Planner{db: db, now: now, commands: maps.Clone(areaCommands), epoch: rand.Text(),
		subscribers: map[chan int64]struct{}{}}
}

// Do carries out a command. A *Refusal as the error means the rules refuse it.
func (p *Planner) Do(ctx context.Context, email string, c Command) (Result, error) {
	run, known := p.commands[c.Type]
	if !known || c.ID == "" || len(c.ID) > longestID {
		return Result{}, refuse(Invalid)
	}
	var done change
	revision, err := p.signedIn(ctx, email, func(t *transaction) (bool, error) {
		// Before the id is looked up: a done command answers its own person only.
		if c.For != "" {
			if err := t.actsFor(c.For); err != nil {
				return false, err
			}
		}
		var seen bool
		err := t.QueryRowContext(ctx, "SELECT EXISTS (SELECT 1 FROM command WHERE id = ?)", c.ID).Scan(&seen)
		if err != nil || seen {
			return false, err
		}
		if done, err = run(ctx, t, c.Args); err != nil {
			return false, err
		}
		old := t.now.Add(-commandsKept).UTC().Format(timeLayout)
		if _, err := t.ExecContext(ctx, "DELETE FROM command WHERE at < ?", old); err != nil {
			return false, err
		}
		_, err = t.ExecContext(ctx, "INSERT INTO command (id, at) VALUES (?, ?)", c.ID, t.now.UTC().Format(timeLayout))
		return done.changed, err
	})
	if err != nil {
		return Result{}, err
	}
	return Result{Before: done.before, After: done.after, Changed: done.changed, Revision: revision, KitchenKept: done.kitchenKept}, nil
}

// CheckPerson refuses, as OtherPerson, what was made for somebody else than the person signed in.
// For a change that is no Command: an email stays one person's, so the answer holds afterwards.
func (p *Planner) CheckPerson(ctx context.Context, email, person string) error {
	_, err := p.signedIn(ctx, email, func(t *transaction) (bool, error) { return false, t.actsFor(person) })
	return err
}

func (t *transaction) actsFor(person string) error {
	if person != t.actor.id {
		return refuse(OtherPerson)
	}
	return nil
}

// Snapshot gives the household as this person may see it.
func (p *Planner) Snapshot(ctx context.Context, email string) (Snapshot, error) {
	var s Snapshot
	revision, err := p.signedIn(ctx, email, func(t *transaction) (bool, error) {
		s.Today = t.today
		s.DaysFrom, s.DaysTo = addDays(t.today, -daysShown), addDays(t.today, daysShown)
		if err := t.QueryRowContext(ctx, "SELECT time_zone FROM household").Scan(&s.TimeZone); err != nil {
			return false, err
		}
		for _, fill := range areaSnapshots {
			if err := fill(ctx, t, &s); err != nil {
				return false, err
			}
		}
		return false, nil
	})
	if err != nil {
		return Snapshot{}, err
	}
	s.Epoch, s.Revision = p.epoch, revision
	return s, nil
}

// Revision gives the epoch and revision a snapshot would carry, without the cost of one.
func (p *Planner) Revision(ctx context.Context, email string) (epoch string, revision int64, err error) {
	revision, err = p.signedIn(ctx, email, func(*transaction) (bool, error) { return false, nil })
	return p.epoch, revision, err
}

// Subscribe gives the revision after each change. A reader that falls behind gets the newest
// only. stop ends the subscription.
func (p *Planner) Subscribe() (revisions <-chan int64, stop func()) {
	ch := make(chan int64, 1)
	p.mu.Lock()
	defer p.mu.Unlock()
	p.subscribers[ch] = struct{}{}
	return ch, func() {
		p.mu.Lock()
		defer p.mu.Unlock()
		delete(p.subscribers, ch)
	}
}

func (p *Planner) publish(revision int64) {
	p.mu.Lock()
	defer p.mu.Unlock()
	for ch := range p.subscribers {
		newest := revision
		// Changes can be told out of order, and a newer one waiting must not be lost.
		select {
		case waiting := <-ch:
			newest = max(newest, waiting)
		default:
		}
		ch <- newest
	}
}

func (p *Planner) signedIn(ctx context.Context, email string, work func(*transaction) (bool, error)) (int64, error) {
	email = strings.ToLower(strings.TrimSpace(email))
	if email == "" {
		return 0, errors.New("nobody is signed in")
	}
	return p.transact(ctx, func(t *transaction) (bool, error) {
		joined, err := join(ctx, t, email)
		if err != nil {
			return false, fmt.Errorf("sign in: %w", err)
		}
		changed, err := work(t)
		return joined || changed, err
	})
}

// transact settles the days that have passed, does the work, and raises the revision if either
// changed anything. work reports whether it did.
func (p *Planner) transact(ctx context.Context, work func(*transaction) (bool, error)) (int64, error) {
	tx, err := p.db.BeginTx(ctx, nil)
	if err != nil {
		return 0, err
	}
	defer tx.Rollback() //nolint:errcheck // does nothing once committed

	t := &transaction{Tx: tx, now: p.now()}
	if err := t.readToday(ctx); err != nil {
		return 0, err
	}
	settled, err := settle(ctx, t)
	if err != nil {
		return 0, fmt.Errorf("settle passed days: %w", err)
	}
	worked, err := work(t)
	if err != nil {
		return 0, err
	}
	changed := settled || worked
	if changed {
		if _, err := t.ExecContext(ctx, "UPDATE household SET revision = revision + 1"); err != nil {
			return 0, err
		}
	}
	var revision int64
	if err := t.QueryRowContext(ctx, "SELECT revision FROM household").Scan(&revision); err != nil {
		return 0, err
	}
	if err := tx.Commit(); err != nil {
		return 0, err
	}
	if changed {
		p.publish(revision)
	}
	return revision, nil
}

// readToday dates the transaction by the household's time zone, or UTC while it has none.
func (t *transaction) readToday(ctx context.Context) error {
	var name string
	if err := t.QueryRowContext(ctx, "SELECT time_zone FROM household").Scan(&name); err != nil {
		return err
	}
	zone, err := time.LoadLocation(name) // "" is UTC
	if err != nil {
		return fmt.Errorf("the household's time zone: %w", err)
	}
	t.today = t.now.In(zone).Format(dateLayout)
	return nil
}

// addDays takes a date this package wrote or has checked.
func addDays(date string, days int) string {
	d, err := time.Parse(dateLayout, date)
	if err != nil {
		panic("not a date")
	}
	return d.AddDate(0, 0, days).Format(dateLayout)
}
