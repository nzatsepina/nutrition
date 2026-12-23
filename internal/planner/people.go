package planner

import (
	"context"
	"database/sql"
	"errors"
)

var peopleCommands = map[string]command{}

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
			address := "/api/picture/" + picture.String
			p.Picture = &address
		}
		s.People = append(s.People, p)
	}
	return rows.Err()
}
