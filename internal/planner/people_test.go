package planner

import (
	"context"
	"encoding/json"
	"maps"
	"slices"
	"strings"
	"sync"
	"testing"
	"time"
)

// pair makes alex the admin and sam a member who joined after.
func pair(t *testing.T) (f *fixture, alexID, samID string) {
	t.Helper()
	f = newFixture(t)
	alexID = f.see(t, context.Background(), alex).Me.ID
	f.clock = f.clock.Add(time.Minute)
	samID = f.see(t, context.Background(), sam).Me.ID
	return f, alexID, samID
}

func (f *fixture) must(t *testing.T, email, typ, args string) Result {
	t.Helper()
	r, err := f.do(email, typ, args)
	if err != nil {
		t.Fatalf("%s %s: %v", typ, args, err)
	}
	return r
}

func shownTargets(t Targets) string {
	b, _ := json.Marshal(t)
	return string(b)
}

const someBody = `{"sex":"female","age":38,"heightCm":168,"weightKg":65,"activity":2,"aim":"maintain","pace":null}`

func TestPeopleTargetsAreSuggestedFromTheBody(t *testing.T) {
	t.Parallel()
	f := newFixture(t)
	for body, want := range map[string]string{
		// Fibre falls on a half here, which goes up.
		someBody: `{"kcal":1750,"protein":85,"fibre":25}`,
		`{"sex":"male","age":45,"heightCm":183,"weightKg":92.5,"activity":0,"aim":"lose","pace":0.5}`: `{"kcal":1300,"protein":150,"fibre":18}`,
		`{"sex":"male","age":25,"heightCm":175,"weightKg":70,"activity":4,"aim":"gain","pace":null}`:  `{"kcal":2950,"protein":110,"fibre":41}`,
		// Never under 1200 kcal.
		`{"sex":"female","age":80,"heightCm":150,"weightKg":45,"activity":0,"aim":"lose","pace":0.5}`: `{"kcal":1200,"protein":70,"fibre":17}`,
	} {
		f.must(t, alex, "me.body", body)
		s := f.see(t, context.Background(), alex)
		if got := shownTargets(s.People[0].Targets); got != want {
			t.Errorf("%s: %s, want %s", body, got, want)
		}
	}
}

func TestPeopleOverridesStandOnTopOfTheSuggestedTargets(t *testing.T) {
	t.Parallel()
	f := newFixture(t)
	inForce := func() string { return shownTargets(f.see(t, context.Background(), alex).People[0].Targets) }

	f.must(t, alex, "me.targets", `{"kcal":1900,"protein":null,"fibre":null}`)
	if got := inForce(); got != `{"kcal":1900,"protein":null,"fibre":null}` {
		t.Errorf("with no body: %s", got)
	}
	f.must(t, alex, "me.body", someBody)
	if got := inForce(); got != `{"kcal":1900,"protein":85,"fibre":25}` {
		t.Errorf("body saved after an override: %s", got)
	}
	r := f.must(t, alex, "me.targets", `{"kcal":null,"protein":120,"fibre":null}`)
	if got := inForce(); got != `{"kcal":1750,"protein":120,"fibre":25}` {
		t.Errorf("override replaced: %s", got)
	}
	if before, ok := r.Before.(Targets); !ok || before.Kcal == nil || *before.Kcal != 1900 {
		t.Errorf("before: %+v", r.Before)
	}
}

func TestPeopleSeeNothingPrivateOfOneAnother(t *testing.T) {
	t.Parallel()
	f, _, _ := pair(t)
	f.must(t, sam, "me.body", `{"sex":"female","age":38,"heightCm":168.25,"weightKg":65.75,"activity":2,"aim":"lose","pace":0.25}`)
	// The household's zone is sent to everyone, so it is the admin's before the member names one.
	f.must(t, alex, "me.profile", `{"timeZone":"Europe/Lisbon"}`)
	f.must(t, sam, "me.targets", `{"kcal":4321,"protein":null,"fibre":null}`)
	f.must(t, sam, "me.profile", `{"timeZone":"Pacific/Chatham"}`)
	f.must(t, sam, "me.settings", `{"appearance":"dark","weekStart":"sunday"}`)

	s := f.see(t, context.Background(), alex)
	whole, err := json.Marshal(s)
	if err != nil {
		t.Fatal(err)
	}
	for _, private := range []string{sam, "168.25", "65.75", "Pacific/Chatham"} {
		if strings.Contains(string(whole), private) {
			t.Errorf("another member is sent %q", private)
		}
	}
	if s.Me.Body != nil || s.Me.Overrides != (Targets{}) {
		t.Errorf("own body and overrides: %+v", s.Me)
	}
	var sent struct{ People []map[string]any }
	if err := json.Unmarshal(whole, &sent); err != nil {
		t.Fatal(err)
	}
	for _, p := range sent.People {
		if got := strings.Join(slices.Sorted(maps.Keys(p)), " "); got != "id name picture role targets" {
			t.Errorf("a person is sent as %s", got)
		}
	}
	if got := shownTargets(s.People[1].Targets); !strings.Contains(got, `"kcal":4321`) {
		t.Errorf("the other's targets: %s", got)
	}
}

func TestPeopleCommandsAboutOneselfTakeNoPerson(t *testing.T) {
	t.Parallel()
	f, _, samID := pair(t)
	named := `"person":"` + samID + `"`
	for typ, args := range map[string]string{
		"me.profile":  `{"name":"Kim",` + named + `}`,
		"me.body":     strings.TrimSuffix(someBody, "}") + "," + named + "}",
		"me.targets":  `{"kcal":1900,` + named + `}`,
		"me.settings": `{"appearance":"dark",` + named + `}`,
	} {
		if _, err := f.do(alex, typ, args); code(err) != Invalid {
			t.Errorf("%s: %v", typ, err)
		}
	}
}

func TestPeopleDetailsOutOfRangeAreRefused(t *testing.T) {
	t.Parallel()
	f := newFixture(t)
	body := func(field, value string) string {
		var all map[string]json.RawMessage
		if err := json.Unmarshal([]byte(someBody), &all); err != nil {
			t.Fatal(err)
		}
		if value == "" {
			delete(all, field)
		} else {
			all[field] = json.RawMessage(value)
		}
		b, _ := json.Marshal(all)
		return string(b)
	}
	cases := [][2]string{
		{"me.body", body("sex", `"other"`)},
		{"me.body", body("age", "9")},
		{"me.body", body("age", "101")},
		{"me.body", body("heightCm", "99")},
		{"me.body", body("heightCm", "231")},
		{"me.body", body("weightKg", "29")},
		{"me.body", body("weightKg", "251")},
		{"me.body", body("activity", "5")},
		{"me.body", body("activity", "-1")},
		{"me.body", body("activity", "")},
		{"me.body", body("aim", `"bulk"`)},
		{"me.body", body("pace", "2")},
		{"me.targets", `{"kcal":499}`},
		{"me.targets", `{"protein":9}`},
		{"me.targets", `{"protein":10000}`},
		{"me.targets", `{"fibre":0}`},
		{"me.profile", `{"name":"  "}`},
		{"me.profile", `{"name":"` + strings.Repeat("é", 61) + `"}`},
		{"me.profile", `{"name":"a\nb"}`},
		{"me.profile", `{"timeZone":"Local"}`},
		{"me.profile", `{"timeZone":""}`},
		{"me.profile", `{"timeZone":"Nowhere/Atall"}`},
		{"me.profile", `{"picture":"https://example.com/a.png"}`},
		{"me.settings", `{"appearance":"blue"}`},
		{"me.settings", `{"weekStart":"friday"}`},
	}
	for _, c := range cases {
		if _, err := f.do(alex, c[0], c[1]); code(err) != Invalid {
			t.Errorf("%s %s: %v", c[0], c[1], err)
		}
	}
}

func TestPeopleChangeTheirNameTimeZoneAndSettings(t *testing.T) {
	t.Parallel()
	f, _, _ := pair(t)
	f.must(t, alex, "me.profile", `{"name":"  Alex Example ","timeZone":"Asia/Tokyo"}`)
	f.must(t, alex, "me.settings", `{"weekStart":"sunday"}`)
	me := f.see(t, context.Background(), alex).Me

	if me.Name != "Alex Example" || me.TimeZone != "Asia/Tokyo" || me.Settings != (Settings{"system", "sunday"}) {
		t.Errorf("%+v", me)
	}
	if got := f.text(t, "SELECT time_zone FROM household"); got != "Asia/Tokyo" {
		t.Errorf("the household's zone %q", got)
	}
}

func TestPeopleRolesAreChangedByAdminsOnly(t *testing.T) {
	t.Parallel()
	f, alexID, samID := pair(t)
	role := func(person, role string) string { return `{"person":"` + person + `","role":"` + role + `"}` }

	for name, c := range map[string]struct {
		email, args string
		want        Code
	}{
		"a member":          {sam, role(samID, RoleAdmin), NotAllowed},
		"the last admin":    {alex, role(alexID, RoleMember), NotAllowed},
		"nobody by that id": {alex, role("nobody", RoleAdmin), NotFound},
		"a role of no kind": {alex, role(samID, "owner"), Invalid},
	} {
		if _, err := f.do(c.email, "member.role", c.args); code(err) != c.want {
			t.Errorf("%s: %v", name, err)
		}
	}

	f.must(t, sam, "me.profile", `{"timeZone":"America/Lima"}`)
	f.must(t, alex, "me.profile", `{"timeZone":"Asia/Tokyo"}`)
	f.must(t, alex, "member.role", role(samID, RoleAdmin))
	f.must(t, alex, "member.role", role(alexID, RoleMember))
	s := f.see(t, context.Background(), alex)
	if s.Me.Role != RoleMember || s.People[1].Role != RoleAdmin {
		t.Errorf("roles: %+v", s.People)
	}
	if got := f.text(t, "SELECT time_zone FROM household"); got != "America/Lima" {
		t.Errorf("the household's zone %q", got)
	}
}

func TestPeopleWhoAreBothAdminCannotBothStepDownAtOnce(t *testing.T) {
	t.Parallel()
	f, alexID, samID := pair(t)
	f.must(t, alex, "member.role", `{"person":"`+samID+`","role":"admin"}`)

	var all sync.WaitGroup
	for email, id := range map[string]string{alex: alexID, sam: samID} {
		all.Add(1)
		go func() {
			defer all.Done()
			_, err := f.do(email, "member.role", `{"person":"`+id+`","role":"member"}`)
			if err != nil && code(err) != NotAllowed {
				t.Error(err)
			}
		}()
	}
	all.Wait()

	if got := f.text(t, "SELECT sum(role = 'admin') FROM person"); got != "1" {
		t.Errorf("admins: %s", got)
	}
}
