package planner

import (
	"context"
	"crypto/rand"
	"database/sql"
	"errors"
	"strings"
	"time"
	"unicode"
	"unicode/utf8"
)

type timeZoneKey struct{}

// WithTimeZone notes the time zone the caller's browser names. It is used only while the person
// or the household has none.
func WithTimeZone(ctx context.Context, name string) context.Context {
	return context.WithValue(ctx, timeZoneKey{}, name)
}

func browserTimeZone(ctx context.Context) string {
	name, _ := ctx.Value(timeZoneKey{}).(string)
	// "Local" would be the server's own zone.
	if name == "Local" {
		return ""
	}
	if _, err := time.LoadLocation(name); err != nil {
		return ""
	}
	return name
}

// join makes the signed-in person the transaction's actor, adding them to the household at their
// first sign-in. It reports whether it changed anything.
func join(ctx context.Context, t *transaction, email string) (bool, error) {
	var had string
	var joined bool
	err := t.QueryRowContext(ctx, "SELECT id, role, time_zone FROM person WHERE email = ?", email).
		Scan(&t.actor.id, &t.actor.role, &had)
	if errors.Is(err, sql.ErrNoRows) {
		joined = true
		err = addPerson(ctx, t, email)
	}
	if err != nil {
		return false, err
	}

	var zone string
	if had == "" {
		zone = browserTimeZone(ctx)
	}
	if zone != "" {
		if err := giveTimeZone(ctx, t, zone); err != nil {
			return false, err
		}
	}
	if joined {
		// The first person's arrival: no day before today was ever planned.
		_, err := t.ExecContext(ctx, "UPDATE household SET settled_through = ? WHERE settled_through = ''",
			addDays(t.today, -1))
		if err != nil {
			return false, err
		}
	}
	return joined || zone != "", nil
}

func addPerson(ctx context.Context, t *transaction, email string) error {
	var others int
	if err := t.QueryRowContext(ctx, "SELECT count(*) FROM person").Scan(&others); err != nil {
		return err
	}
	t.actor = actor{id: rand.Text(), role: RoleMember}
	if others == 0 {
		t.actor.role = RoleAdmin
	}
	_, err := t.ExecContext(ctx, "INSERT INTO person (id, email, name, role, joined_at) VALUES (?, ?, ?, ?, ?)",
		t.actor.id, email, firstName(email), t.actor.role, t.now.UTC().Format(timeLayout))
	return err
}

// firstName is what a person is called until they say. Others see it, so it takes no more of
// their address than a first name is likely to be.
func firstName(email string) string {
	name := email
	if end := strings.IndexFunc(email, func(r rune) bool {
		return r == '.' || r == '+' || r == '@' || unicode.IsDigit(r)
	}); end >= 0 {
		name = email[:end]
	}
	if name == "" {
		return "Member"
	}
	first, size := utf8.DecodeRuneInString(name)
	return string(unicode.ToUpper(first)) + name[size:]
}

// giveTimeZone gives the actor a time zone, and the household too if it has none or the actor is
// its longest-standing admin, then dates the transaction anew.
func giveTimeZone(ctx context.Context, t *transaction, zone string) error {
	var had string
	if err := t.QueryRowContext(ctx, "SELECT time_zone FROM household").Scan(&had); err != nil {
		return err
	}
	if _, err := t.ExecContext(ctx, "UPDATE person SET time_zone = ? WHERE id = ?", zone, t.actor.id); err != nil {
		return err
	}
	_, err := t.ExecContext(ctx, `UPDATE household SET time_zone = ? WHERE time_zone = '' OR ? =
		(SELECT id FROM person WHERE role = 'admin' ORDER BY joined_at, rowid LIMIT 1)`, zone, t.actor.id)
	if err != nil {
		return err
	}
	if err := t.readToday(ctx); err != nil || had != "" {
		return err
	}
	// The first join dated its mark in UTC. Where this zone is still on an earlier date, that
	// would skip its today. A mark that settling has since moved is left alone.
	yesterday := addDays(t.today, -1)
	_, err = t.ExecContext(ctx, `UPDATE household SET settled_through = ? WHERE settled_through > ? AND
		settled_through = (SELECT date(substr(min(joined_at), 1, 10), '-1 day') FROM person)`, yesterday, yesterday)
	return err
}
