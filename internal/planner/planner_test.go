package planner

import (
	"context"
	"crypto/rand"
	"database/sql"
	"encoding/json"
	"errors"
	"reflect"
	"sync"
	"testing"
	"time"

	"github.com/nzatsepina/nutrition/internal/store"
)

const (
	alex = "alex@example.com"
	sam  = "sam@example.com"
)

type fixture struct {
	*Planner
	db    *sql.DB
	clock time.Time
}

// newFixture starts at noon UTC on a Wednesday, with a command that names the household's zone
// after its argument, or writes it and then refuses.
func newFixture(t *testing.T) *fixture {
	t.Helper()
	db, err := store.Open(context.Background(), t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = db.Close() })
	f := &fixture{db: db, clock: time.Date(2030, 3, 13, 12, 0, 0, 0, time.UTC)}
	f.Planner = New(db, func() time.Time { return f.clock })
	f.commands["test.set"] = func(ctx context.Context, t *transaction, args json.RawMessage) (change, error) {
		a, err := decode[struct {
			Zone   string
			Refuse bool
		}](args)
		if err != nil {
			return change{}, err
		}
		var was string
		if err := t.QueryRowContext(ctx, "SELECT time_zone FROM household").Scan(&was); err != nil {
			return change{}, err
		}
		if _, err := t.ExecContext(ctx, "UPDATE household SET time_zone = ?", a.Zone); err != nil {
			return change{}, err
		}
		if a.Refuse {
			return change{}, refuse(Changed)
		}
		return change{before: was, after: a.Zone, changed: was != a.Zone}, nil
	}
	return f
}

// do sends a command under an id of its own.
func (f *fixture) do(email, typ, args string) (Result, error) {
	return f.Do(context.Background(), email, Command{ID: rand.Text(), Type: typ, Args: json.RawMessage(args)})
}

func (f *fixture) set(id, args string) (Result, error) {
	return f.Do(context.Background(), alex, Command{ID: id, Type: "test.set", Args: json.RawMessage(args)})
}

func (f *fixture) see(t *testing.T, ctx context.Context, email string) Snapshot {
	t.Helper()
	s, err := f.Snapshot(ctx, email)
	if err != nil {
		t.Fatal(err)
	}
	return s
}

func (f *fixture) text(t *testing.T, query string) (got string) {
	t.Helper()
	if err := f.db.QueryRow(query).Scan(&got); err != nil {
		t.Fatal(err)
	}
	return got
}

func code(err error) Code {
	var r *Refusal
	if errors.As(err, &r) {
		return r.Code
	}
	return ""
}

func TestJoinMakesTheFirstPersonAdminAndTheRestMembers(t *testing.T) {
	t.Parallel()
	f := newFixture(t)
	first := f.see(t, context.Background(), alex)
	f.clock = f.clock.Add(time.Minute)
	f.see(t, context.Background(), sam)
	again := f.see(t, context.Background(), " Alex@Example.com ")

	if first.Me.Role != RoleAdmin || first.Me.Name != "Alex" || first.Me.Email != alex {
		t.Errorf("first: %+v", first.Me)
	}
	if again.Me.ID != first.Me.ID || len(again.People) != 2 {
		t.Fatalf("the same address joined twice: %+v", again.People)
	}
	if again.People[0].ID != first.Me.ID || again.People[1].Role != RoleMember {
		t.Errorf("people: %+v", again.People)
	}
}

func TestJoinNamesAPersonByTheStartOfTheirAddressUntilTheySay(t *testing.T) {
	t.Parallel()
	f := newFixture(t)
	for email, want := range map[string]string{
		"robin.example@example.com": "Robin",
		"kim92@example.com":         "Kim",
		"jo+food@example.com":       "Jo",
		"élodie@example.com":        "Élodie",
		"anna_smith@example.com":    "Anna",
		"anna-smith@example.com":    "Anna",
		"жанна@example.com":         "Жанна",
		"1984@example.com":          "Member",
		".sam@example.com":          "Member",
	} {
		if got := f.see(t, context.Background(), email).Me.Name; got != want {
			t.Errorf("%s: %q, want %q", email, got, want)
		}
	}
}

func TestJoinOfManyAtOnceMakesOneAdmin(t *testing.T) {
	t.Parallel()
	f := newFixture(t)
	var all sync.WaitGroup
	for _, email := range []string{alex, sam, "robin@example.com", "kim@example.com", "jo@example.com", alex, sam} {
		all.Add(1)
		go func() {
			defer all.Done()
			if _, err := f.Snapshot(context.Background(), email); err != nil {
				t.Error(err)
			}
		}()
	}
	all.Wait()

	if got := f.text(t, "SELECT count(*) || ' ' || sum(role = 'admin') FROM person"); got != "5 1" {
		t.Errorf("people and admins: %s", got)
	}
}

func TestJoinNeedsAnEmail(t *testing.T) {
	t.Parallel()
	f := newFixture(t)
	if _, err := f.Snapshot(context.Background(), "  "); err == nil {
		t.Error("nobody joined")
	}
}

func TestJoinTakesTheBrowsersTimeZoneOnlyWhileNoneIsKnown(t *testing.T) {
	t.Parallel()
	f := newFixture(t)
	f.clock = time.Date(2030, 3, 13, 23, 30, 0, 0, time.UTC)
	ctx := context.Background()
	in := func(zone string) context.Context { return WithTimeZone(ctx, zone) }
	household := func() string { return f.text(t, "SELECT time_zone FROM household") }

	// The admin joins with no browser, then a member's browser is the first to name a zone.
	f.see(t, in("Local"), alex)
	f.clock = f.clock.Add(time.Minute)
	f.see(t, in("Nowhere/Atall"), sam)
	if got := household(); got != "" {
		t.Fatalf("household zone %q", got)
	}
	if got := f.see(t, ctx, alex).TimeZone; got != "" {
		t.Errorf("a household with no zone is sent %q", got)
	}
	s := f.see(t, in("Asia/Tokyo"), sam)
	if s.Me.TimeZone != "Asia/Tokyo" || s.Today != "2030-03-14" || household() != "Asia/Tokyo" {
		t.Errorf("member's zone %q, today %s, household %q", s.Me.TimeZone, s.Today, household())
	}

	// The longest-standing admin's own zone then takes over, once.
	s = f.see(t, in("America/Lima"), alex)
	if s.Today != "2030-03-13" || s.TimeZone != "America/Lima" || household() != "America/Lima" {
		t.Errorf("today %s in %q, household %q", s.Today, s.TimeZone, household())
	}
	s = f.see(t, in("Europe/Lisbon"), alex)
	if s.Me.TimeZone != "America/Lima" || household() != "America/Lima" {
		t.Errorf("a known zone was replaced: %q, %q", s.Me.TimeZone, household())
	}
}

func TestSnapshotSendsTheHouseholdsZoneNotThePersons(t *testing.T) {
	t.Parallel()
	f := newFixture(t)
	f.see(t, WithTimeZone(context.Background(), "America/Lima"), alex)
	f.clock = f.clock.Add(time.Minute)

	s := f.see(t, WithTimeZone(context.Background(), "Asia/Tokyo"), sam)
	if s.TimeZone != "America/Lima" || s.Me.TimeZone != "Asia/Tokyo" {
		t.Errorf("household's zone %q, person's %q", s.TimeZone, s.Me.TimeZone)
	}
}

func TestJoinOfTheFirstPersonStartsSettlingAtYesterday(t *testing.T) {
	t.Parallel()
	f := newFixture(t)
	f.see(t, WithTimeZone(context.Background(), "Pacific/Kiritimati"), alex)

	if got := f.text(t, "SELECT settled_through FROM household"); got != "2030-03-13" {
		t.Errorf("settled through %s", got)
	}
}

func TestJoinSettlesFromTheHouseholdsFirstZoneWhileNothingHasBeenSettled(t *testing.T) {
	t.Parallel()
	for name, c := range map[string]struct {
		later time.Duration // between joining without a zone and naming one
		want  string
	}{
		"at once":                 {0, "2030-03-11"},
		"after a day was settled": {48 * time.Hour, "2030-03-14"},
	} {
		f := newFixture(t)
		f.clock = time.Date(2030, 3, 13, 2, 0, 0, 0, time.UTC)
		f.see(t, context.Background(), alex)
		f.clock = f.clock.Add(c.later)
		f.see(t, WithTimeZone(context.Background(), "America/Lima"), alex)

		if got := f.text(t, "SELECT settled_through FROM household"); got != c.want {
			t.Errorf("%s: settled through %s, want %s", name, got, c.want)
		}
	}
}

func TestSnapshotEpochIsNewEachTimeThePlannerStarts(t *testing.T) {
	t.Parallel()
	f := newFixture(t)
	first := f.see(t, context.Background(), alex).Epoch
	again := f.see(t, context.Background(), alex).Epoch
	f.Planner = New(f.db, func() time.Time { return f.clock })
	restarted := f.see(t, context.Background(), alex).Epoch

	if first == "" || again != first || restarted == first {
		t.Errorf("epochs %q, %q, then %q", first, again, restarted)
	}
}

func TestCommandIsDoneOnceHoweverOftenItIsSent(t *testing.T) {
	t.Parallel()
	f := newFixture(t)
	first, err := f.set("c1", `{"zone":"Asia/Tokyo"}`)
	if err != nil {
		t.Fatal(err)
	}
	again, err := f.set("c1", `{"zone":"America/Lima"}`)
	if err != nil {
		t.Fatal(err)
	}

	if first.Before != "" || first.After != "Asia/Tokyo" {
		t.Errorf("first: %+v", first)
	}
	if again.After != nil || again.Revision != first.Revision {
		t.Errorf("again: %+v", again)
	}
	if got := f.text(t, "SELECT time_zone FROM household"); got != "Asia/Tokyo" {
		t.Errorf("zone %q", got)
	}
}

func TestCommandRefusedLeavesNothingBehind(t *testing.T) {
	t.Parallel()
	f := newFixture(t)
	f.see(t, context.Background(), alex)
	_, err := f.set("c1", `{"zone":"Asia/Tokyo","refuse":true}`)

	if code(err) != Changed {
		t.Fatalf("got %v", err)
	}
	if got := f.text(t, "SELECT time_zone || '/' || (SELECT count(*) FROM command) FROM household"); got != "/0" {
		t.Errorf("left %q", got)
	}
}

func TestCommandForAnotherPersonIsRefusedBeforeItsIDIsLookedUp(t *testing.T) {
	t.Parallel()
	f := newFixture(t)
	ctx := context.Background()
	owner := f.see(t, ctx, alex).Me.ID
	c := Command{ID: "c1", Type: "test.set", For: owner, Args: json.RawMessage(`{"zone":"Asia/Tokyo"}`)}
	if _, err := f.Do(ctx, "sam@example.com", c); code(err) != OtherPerson {
		t.Fatalf("before it was done: %v", err)
	}
	if got := f.text(t, "SELECT time_zone || '/' || (SELECT count(*) FROM command) FROM household"); got != "/0" {
		t.Errorf("left %q", got)
	}
	if _, err := f.Do(ctx, alex, c); err != nil {
		t.Fatal(err)
	}
	if _, err := f.Do(ctx, "sam@example.com", c); code(err) != OtherPerson {
		t.Errorf("once done: %v", err)
	}
}

func TestCommandThatCannotBeReadIsRefused(t *testing.T) {
	t.Parallel()
	f := newFixture(t)
	for name, c := range map[string]Command{
		"no id":            {Type: "test.set", Args: json.RawMessage(`{}`)},
		"unknown type":     {ID: "c1", Type: "test.unknown", Args: json.RawMessage(`{}`)},
		"no arguments":     {ID: "c2", Type: "test.set"},
		"unknown argument": {ID: "c3", Type: "test.set", Args: json.RawMessage(`{"person":"x"}`)},
		"two values":       {ID: "c4", Type: "test.set", Args: json.RawMessage(`{} {}`)},
	} {
		if _, err := f.Do(context.Background(), alex, c); code(err) != Invalid {
			t.Errorf("%s: %v", name, err)
		}
	}
	if _, err := f.do(alex, "test.set", `{}`); err != nil {
		t.Errorf("one that can be read: %v", err)
	}
}

func TestCommandRaisesTheRevisionAndTellsSubscribersOnlyOfAChange(t *testing.T) {
	t.Parallel()
	f := newFixture(t)
	start := f.see(t, context.Background(), alex).Revision
	heard, stop := f.Subscribe()

	f.see(t, context.Background(), alex)
	same, err := f.set("c1", `{"zone":""}`)
	if err != nil {
		t.Fatal(err)
	}
	if same.Revision != start || len(heard) != 0 {
		t.Fatalf("revision %d from %d, %d heard", same.Revision, start, len(heard))
	}

	// Two changes unread: only the newer is kept.
	for id, args := range []string{`{"zone":"Asia/Tokyo"}`, `{"zone":"America/Lima"}`} {
		if _, err := f.set(string(rune('a'+id)), args); err != nil {
			t.Fatal(err)
		}
	}
	if got := <-heard; got != start+2 {
		t.Errorf("heard %d, started at %d", got, start)
	}
	// Two changes can be told in the other order than they were made.
	f.publish(start + 9)
	f.publish(start + 8)
	if got := <-heard; got != start+9 {
		t.Errorf("heard %d after %d", got, start+9)
	}
	stop()
	if _, err := f.set("c2", `{"zone":""}`); err != nil {
		t.Fatal(err)
	}
	if len(heard) != 0 {
		t.Error("heard after stopping")
	}
}

func TestCommandIDsAreForgottenAfterThirtyDays(t *testing.T) {
	t.Parallel()
	f := newFixture(t)
	start := f.clock
	for _, step := range []struct {
		id    string
		after time.Duration
	}{{"old", 0}, {"younger", 2 * 24 * time.Hour}, {"new", 31 * 24 * time.Hour}} {
		f.clock = start.Add(step.after)
		if _, err := f.set(step.id, `{"zone":""}`); err != nil {
			t.Fatal(err)
		}
	}
	if got := f.text(t, "SELECT group_concat(id, ' ' ORDER BY id) FROM command"); got != "new younger" {
		t.Errorf("remembered: %s", got)
	}
}

func TestCommandNamedByTwoAreasStopsTheStart(t *testing.T) {
	t.Parallel()
	defer func() {
		if recover() == nil {
			t.Error("merged")
		}
	}()
	one := map[string]command{"a.b": nil}
	merge(one, one)
}

func TestSnapshotOfANewHouseholdHasNoNullList(t *testing.T) {
	t.Parallel()
	f := newFixture(t)
	s := f.see(t, context.Background(), alex)

	var lists func(path string, v reflect.Value)
	lists = func(path string, v reflect.Value) {
		switch v.Kind() {
		case reflect.Struct:
			for i := range v.NumField() {
				lists(path+"."+v.Type().Field(i).Name, v.Field(i))
			}
		case reflect.Slice, reflect.Map:
			if v.IsNil() {
				t.Errorf("%s is null", path)
				return
			}
			if v.Kind() == reflect.Slice {
				for i := range v.Len() {
					lists(path, v.Index(i))
				}
			}
		}
	}
	lists("snapshot", reflect.ValueOf(s))

	if len(s.Days) != 29 || s.Days[0].Date != "2030-02-27" || s.Days[28].Date != "2030-03-27" ||
		s.DaysFrom != "2030-02-27" || s.Today != "2030-03-13" || s.DaysTo != "2030-03-27" {
		t.Errorf("%d days, %s to %s, today %s", len(s.Days), s.DaysFrom, s.DaysTo, s.Today)
	}
}

func TestSnapshotHoldsTheCallersBodyAndNobodyElses(t *testing.T) {
	t.Parallel()
	f := newFixture(t)
	me := f.see(t, context.Background(), alex).Me
	_, err := f.db.Exec(`INSERT INTO body (person_id, sex, age, height_cm, weight_kg, activity, aim, override_kcal)
		VALUES (?, 'female', 38, 168, 65, 2, 'maintain', 1800)`, me.ID)
	if err != nil {
		t.Fatal(err)
	}

	own := f.see(t, context.Background(), alex).Me
	if own.Body == nil || own.Body.WeightKg != 65 || own.Overrides.Kcal == nil || *own.Overrides.Kcal != 1800 {
		t.Errorf("own: %+v", own)
	}
	other := f.see(t, context.Background(), sam).Me
	if other.Body != nil || other.Overrides.Kcal != nil {
		t.Errorf("another's: %+v", other)
	}
}
