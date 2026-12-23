package planner

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"math"
	"reflect"
	"strings"
	"time"
	"unicode"
	"unicode/utf8"
)

const longestName = 60

var peopleCommands = map[string]command{
	"me.profile":  changeProfile,
	"me.body":     changeBody,
	"me.targets":  changeTargets,
	"me.settings": changeSettings,
	"member.role": changeRole,
}

type profile struct {
	Name     string `json:"name"`
	TimeZone string `json:"timeZone"`
}

// changeProfile changes what is named and leaves the rest. A picture can only be taken away here.
func changeProfile(ctx context.Context, t *transaction, args json.RawMessage) (change, error) {
	a, err := decode[struct {
		Name     *string         `json:"name"`
		TimeZone *string         `json:"timeZone"`
		Picture  json.RawMessage `json:"picture"`
	}](args)
	if err != nil {
		return change{}, err
	}
	var was profile
	err = t.QueryRowContext(ctx, "SELECT name, time_zone FROM person WHERE id = ?", t.actor.id).
		Scan(&was.Name, &was.TimeZone)
	if err != nil {
		return change{}, err
	}
	now := was
	if a.Name != nil {
		name, ok := cleanName(*a.Name, longestName)
		if !ok {
			return change{}, refuse(Invalid)
		}
		now.Name = name
		if _, err := t.ExecContext(ctx, "UPDATE person SET name = ? WHERE id = ?", name, t.actor.id); err != nil {
			return change{}, err
		}
	}
	if a.TimeZone != nil {
		// "" is UTC and "Local" the server's zone to LoadLocation: neither is a person's.
		if _, err := time.LoadLocation(*a.TimeZone); err != nil || *a.TimeZone == "" || *a.TimeZone == "Local" {
			return change{}, refuse(Invalid)
		}
		now.TimeZone = *a.TimeZone
		if err := giveTimeZone(ctx, t, now.TimeZone); err != nil {
			return change{}, err
		}
	}
	changed := now != was
	if a.Picture != nil {
		if string(a.Picture) != "null" {
			return change{}, refuse(Invalid)
		}
		done, err := t.ExecContext(ctx, "DELETE FROM picture WHERE person_id = ?", t.actor.id)
		if err != nil {
			return change{}, err
		}
		n, err := done.RowsAffected()
		if err != nil {
			return change{}, err
		}
		changed = changed || n > 0
	}
	return change{before: was, after: now, changed: changed}, nil
}

// cleanName trims a name and reports whether it is one line of 1 to longest characters.
func cleanName(name string, longest int) (string, bool) {
	name = strings.TrimSpace(name)
	n := utf8.RuneCountInString(name)
	return name, n >= 1 && n <= longest && utf8.ValidString(name) && strings.IndexFunc(name, unicode.IsControl) < 0
}

// changeBody takes all the body details at once.
func changeBody(ctx context.Context, t *transaction, args json.RawMessage) (change, error) {
	a, err := decode[struct {
		Sex      string   `json:"sex"`
		Age      *int     `json:"age"`
		HeightCm *float64 `json:"heightCm"`
		WeightKg *float64 `json:"weightKg"`
		Activity *int     `json:"activity"`
		Aim      string   `json:"aim"`
		Pace     *float64 `json:"pace"`
	}](args)
	if err != nil {
		return change{}, err
	}
	within := func(v *float64, low, high float64) bool { return v != nil && *v >= low && *v <= high }
	if (a.Sex != "female" && a.Sex != "male") ||
		a.Age == nil || *a.Age < 10 || *a.Age > 100 ||
		!within(a.HeightCm, 100, 230) || !within(a.WeightKg, 30, 250) ||
		a.Activity == nil || *a.Activity < 0 || *a.Activity >= len(activityFactors) ||
		(a.Aim != "lose" && a.Aim != "maintain" && a.Aim != "gain") {
		return change{}, refuse(Invalid)
	}
	if a.Pace != nil && paceKcal[*a.Pace] == 0 {
		return change{}, refuse(Invalid)
	}
	if a.Aim == "maintain" {
		a.Pace = nil
	}
	now := Body{
		Sex: a.Sex, Age: *a.Age, HeightCm: *a.HeightCm, WeightKg: *a.WeightKg,
		Activity: *a.Activity, Aim: a.Aim, Pace: a.Pace,
	}
	was, _, err := readBody(ctx, t, t.actor.id)
	if err != nil {
		return change{}, err
	}
	_, err = t.ExecContext(ctx, `INSERT INTO body (person_id, sex, age, height_cm, weight_kg, activity, aim, pace)
		VALUES (?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT (person_id) DO UPDATE SET sex = excluded.sex,
		age = excluded.age, height_cm = excluded.height_cm, weight_kg = excluded.weight_kg,
		activity = excluded.activity, aim = excluded.aim, pace = excluded.pace`,
		t.actor.id, now.Sex, now.Age, now.HeightCm, now.WeightKg, now.Activity, now.Aim, now.Pace)
	if err != nil {
		return change{}, err
	}
	changed := was == nil || !reflect.DeepEqual(*was, now)
	return change{before: was, after: &now, changed: changed}, storeTargets(ctx, t)
}

// changeTargets replaces all three overrides; null goes back to the suggested target.
func changeTargets(ctx context.Context, t *transaction, args json.RawMessage) (change, error) {
	now, err := decode[Targets](args)
	if err != nil {
		return change{}, err
	}
	allowed := func(v *int, least int) bool { return v == nil || (*v >= least && *v <= 9999) }
	if !allowed(now.Kcal, 500) || !allowed(now.Protein, 10) || !allowed(now.Fibre, 5) {
		return change{}, refuse(Invalid)
	}
	_, was, err := readBody(ctx, t, t.actor.id)
	if err != nil {
		return change{}, err
	}
	_, err = t.ExecContext(ctx, `INSERT INTO body (person_id, override_kcal, override_protein, override_fibre)
		VALUES (?, ?, ?, ?) ON CONFLICT (person_id) DO UPDATE SET override_kcal = excluded.override_kcal,
		override_protein = excluded.override_protein, override_fibre = excluded.override_fibre`,
		t.actor.id, now.Kcal, now.Protein, now.Fibre)
	if err != nil {
		return change{}, err
	}
	return change{before: was, after: now, changed: !reflect.DeepEqual(was, now)}, storeTargets(ctx, t)
}

// storeTargets puts the actor's targets in force where the others may see them.
func storeTargets(ctx context.Context, t *transaction) error {
	body, overrides, err := readBody(ctx, t, t.actor.id)
	if err != nil {
		return err
	}
	var in Targets
	if body != nil {
		in = suggestTargets(*body)
	}
	if overrides.Kcal != nil {
		in.Kcal = overrides.Kcal
	}
	if overrides.Protein != nil {
		in.Protein = overrides.Protein
	}
	if overrides.Fibre != nil {
		in.Fibre = overrides.Fibre
	}
	_, err = t.ExecContext(ctx, "UPDATE person SET kcal = ?, protein = ?, fibre = ? WHERE id = ?",
		in.Kcal, in.Protein, in.Fibre, t.actor.id)
	return err
}

var (
	activityFactors = [...]float64{1.0, 1.15, 1.3, 1.45, 1.6}
	paceKcal        = map[float64]float64{0.25: 275, 0.5: 550}
)

// suggestTargets is the formula the goals page previews, to the same rounding.
func suggestTargets(b Body) Targets {
	sex := -161.0
	if b.Sex == "male" {
		sex = 5
	}
	// The conversions keep the compiler from fusing steps, which the page's arithmetic never does.
	bmr := float64(10*b.WeightKg) + float64(6.25*b.HeightCm) - float64(5*b.Age) + sex
	shift := 0.0
	if b.Aim != "maintain" {
		pace := 0.25
		if b.Pace != nil {
			pace = *b.Pace
		}
		shift = paceKcal[pace]
		if b.Aim == "lose" {
			shift = -shift
		}
	}
	kcal := max(1200, int(math.Round((float64(bmr*activityFactors[b.Activity])+shift)/50))*50)
	perKg := 1.6
	if b.Aim == "maintain" {
		perKg = 1.3
	}
	protein := int(math.Round(b.WeightKg*perKg/5)) * 5
	fibre := int(math.Round(float64(kcal*14) / 1000))
	return Targets{Kcal: &kcal, Protein: &protein, Fibre: &fibre}
}

// changeSettings changes what is named and leaves the rest.
func changeSettings(ctx context.Context, t *transaction, args json.RawMessage) (change, error) {
	a, err := decode[struct {
		Appearance *string `json:"appearance"`
		WeekStart  *string `json:"weekStart"`
	}](args)
	if err != nil {
		return change{}, err
	}
	var was Settings
	err = t.QueryRowContext(ctx, "SELECT appearance, week_start FROM person WHERE id = ?", t.actor.id).
		Scan(&was.Appearance, &was.WeekStart)
	if err != nil {
		return change{}, err
	}
	now := was
	if a.Appearance != nil {
		now.Appearance = *a.Appearance
	}
	if a.WeekStart != nil {
		now.WeekStart = *a.WeekStart
	}
	if (now.Appearance != "system" && now.Appearance != "light" && now.Appearance != "dark") ||
		(now.WeekStart != "monday" && now.WeekStart != "sunday") {
		return change{}, refuse(Invalid)
	}
	_, err = t.ExecContext(ctx, "UPDATE person SET appearance = ?, week_start = ? WHERE id = ?",
		now.Appearance, now.WeekStart, t.actor.id)
	return change{before: was, after: now, changed: now != was}, err
}

type memberRole struct {
	Person string `json:"person"`
	Role   string `json:"role"`
}

func changeRole(ctx context.Context, t *transaction, args json.RawMessage) (change, error) {
	a, err := decode[memberRole](args)
	if err != nil {
		return change{}, err
	}
	if t.actor.role != RoleAdmin {
		return change{}, refuse(NotAllowed)
	}
	if a.Role != RoleAdmin && a.Role != RoleMember {
		return change{}, refuse(Invalid)
	}
	was := memberRole{Person: a.Person}
	var admins int
	err = t.QueryRowContext(ctx, "SELECT role, (SELECT count(*) FROM person WHERE role = 'admin') FROM person WHERE id = ?",
		a.Person).Scan(&was.Role, &admins)
	if errors.Is(err, sql.ErrNoRows) {
		return change{}, refuse(NotFound)
	}
	if err != nil {
		return change{}, err
	}
	if was.Role == a.Role {
		return change{before: was, after: a}, nil
	}
	if was.Role == RoleAdmin && admins == 1 {
		return change{}, refuse(NotAllowed)
	}
	if _, err := t.ExecContext(ctx, "UPDATE person SET role = ? WHERE id = ?", a.Role, a.Person); err != nil {
		return change{}, err
	}
	// The household's zone is the longest-standing admin's, who may now be someone else.
	_, err = t.ExecContext(ctx, `UPDATE household SET time_zone = coalesce(nullif(
		(SELECT time_zone FROM person WHERE role = 'admin' ORDER BY joined_at, rowid LIMIT 1), ''), time_zone)`)
	if err != nil {
		return change{}, err
	}
	return change{before: was, after: a, changed: true}, t.readToday(ctx)
}

// readBody is the only reader of body details. ownID is the acting person's, never anyone else's.
// The body is nil until all of it is known.
func readBody(ctx context.Context, t *transaction, ownID string) (*Body, Targets, error) {
	var (
		sex, aim       sql.NullString
		age, activity  sql.NullInt64
		height, weight sql.NullFloat64
		pace           *float64
		overrides      Targets
	)
	err := t.QueryRowContext(ctx, `SELECT sex, age, height_cm, weight_kg, activity, aim, pace,
		override_kcal, override_protein, override_fibre FROM body WHERE person_id = ?`, ownID).
		Scan(&sex, &age, &height, &weight, &activity, &aim, &pace, &overrides.Kcal, &overrides.Protein, &overrides.Fibre)
	if errors.Is(err, sql.ErrNoRows) {
		return nil, Targets{}, nil
	}
	if err != nil {
		return nil, Targets{}, err
	}
	if !sex.Valid || !age.Valid || !height.Valid || !weight.Valid || !activity.Valid || !aim.Valid {
		return nil, overrides, nil
	}
	return &Body{
		Sex: sex.String, Age: int(age.Int64), HeightCm: height.Float64, WeightKg: weight.Float64,
		Activity: int(activity.Int64), Aim: aim.String, Pace: pace,
	}, overrides, nil
}

func peopleSnapshot(ctx context.Context, t *transaction, s *Snapshot) error {
	me := &s.Me
	me.ID = t.actor.id
	err := t.QueryRowContext(ctx, `SELECT name, email, time_zone, role, appearance, week_start
		FROM person WHERE id = ?`, me.ID).
		Scan(&me.Name, &me.Email, &me.TimeZone, &me.Role, &me.Settings.Appearance, &me.Settings.WeekStart)
	if err != nil {
		return err
	}
	if me.Body, me.Overrides, err = readBody(ctx, t, t.actor.id); err != nil {
		return err
	}

	rows, err := t.QueryContext(ctx, `SELECT person.id, name, picture.id, role, kcal, protein, fibre
		FROM person LEFT JOIN picture ON picture.person_id = person.id ORDER BY joined_at, person.rowid`)
	if err != nil {
		return err
	}
	defer func() { _ = rows.Close() }()
	s.People = []Person{}
	for rows.Next() {
		var p Person
		var picture sql.NullString
		if err := rows.Scan(&p.ID, &p.Name, &picture, &p.Role, &p.Targets.Kcal, &p.Targets.Protein, &p.Targets.Fibre); err != nil {
			return err
		}
		if picture.Valid {
			address := pictureAddress + picture.String
			p.Picture = &address
		}
		s.People = append(s.People, p)
	}
	return rows.Err()
}
