package planner

import (
	"context"
	"crypto/rand"
	"database/sql"
	"encoding/json"
	"errors"
	"math"
	"reflect"
	"slices"
)

const (
	longestServing    = 24
	mostADay          = 20
	mostNutrients     = 64
	longestNutrient   = 40
	largestAmount     = 1e6
	supplementColours = 4 // a supplement beyond them takes this number, which is shown as neutral
)

var supplementCommands = map[string]command{
	"supplement.create":  createSupplement,
	"supplement.update":  updateSupplement,
	"supplement.remove":  removeSupplement,
	"supplement.restore": restoreSupplement,
}

// supplementDetails is what a person says about a supplement.
type supplementDetails struct {
	Name    string             `json:"name"`
	Serving string             `json:"serving"`
	PerDay  float64            `json:"perDay"`
	Takers  []string           `json:"takers"`
	Amounts map[string]float64 `json:"amounts"`
}

// check refuses what makes no sense and tidies the rest, the takers into the order they joined.
func (d *supplementDetails) check(ctx context.Context, t *transaction) error {
	name, named := cleanName(d.Name, longestName)
	serving, served := cleanName(d.Serving, longestServing)
	d.Name, d.Serving = name, serving
	if !named || !served || d.PerDay < 1 || d.PerDay > mostADay || d.PerDay != math.Trunc(d.PerDay) ||
		len(d.Amounts) > mostNutrients {
		return refuse(Invalid)
	}
	for nutrient, amount := range d.Amounts {
		if nutrient == "" || len(nutrient) > longestNutrient || amount <= 0 || amount > largestAmount {
			return refuse(Invalid)
		}
	}
	if d.Amounts == nil {
		d.Amounts = map[string]float64{}
	}

	rows, err := t.QueryContext(ctx, "SELECT id FROM person ORDER BY joined_at, rowid")
	if err != nil {
		return err
	}
	defer func() { _ = rows.Close() }()
	var takers []string
	for rows.Next() {
		var id string
		if err := rows.Scan(&id); err != nil {
			return err
		}
		if slices.Contains(d.Takers, id) {
			takers = append(takers, id)
		}
	}
	if len(takers) == 0 || slices.ContainsFunc(d.Takers, func(id string) bool { return !slices.Contains(takers, id) }) {
		return refuse(Invalid)
	}
	d.Takers = takers
	return rows.Err()
}

func createSupplement(ctx context.Context, t *transaction, args json.RawMessage) (change, error) {
	// The screen names a new supplement itself, to show it before the answer comes. The colour it
	// guesses is not taken.
	d, err := decode[struct {
		ID     string `json:"id"`
		Colour int    `json:"colour"`
		supplementDetails
	}](args)
	if err != nil {
		return change{}, err
	}
	id := d.ID
	if id == "" {
		id = rand.Text()
	} else {
		_, _, err := readSupplement(ctx, t, id)
		var unknown *Refusal
		if !dishID.MatchString(id) || err == nil {
			return change{}, refuse(Invalid)
		}
		if !errors.As(err, &unknown) {
			return change{}, err
		}
	}
	if err := d.check(ctx, t); err != nil {
		return change{}, err
	}
	colour, err := freeColour(ctx, t)
	if err != nil {
		return change{}, err
	}
	amounts, takers, err := d.encoded()
	if err != nil {
		return change{}, err
	}
	_, err = t.ExecContext(ctx, `INSERT INTO supplement (id, name, serving, per_day, colour, amounts, takers)
		VALUES (?, ?, ?, ?, ?, ?, ?)`, id, d.Name, d.Serving, d.PerDay, colour, amounts, takers)
	if err != nil {
		return change{}, err
	}
	return change{after: d.supplement(id, colour), changed: true}, nil
}

// freeColour is the first that no supplement the household has is shown in.
func freeColour(ctx context.Context, t *transaction) (int, error) {
	for colour := range supplementColours {
		used, err := colourTaken(ctx, t, colour)
		if err != nil || !used {
			return colour, err
		}
	}
	return supplementColours, nil
}

// colourTaken reports whether a supplement the household has is shown in the colour.
func colourTaken(ctx context.Context, t *transaction, colour int) (bool, error) {
	var taken bool
	err := t.QueryRowContext(ctx,
		"SELECT EXISTS (SELECT 1 FROM supplement WHERE colour = ? AND removed_at IS NULL)", colour).Scan(&taken)
	return taken, err
}

func (d supplementDetails) encoded() (amounts, takers string, err error) {
	a, err := json.Marshal(d.Amounts)
	if err != nil {
		return "", "", err
	}
	b, err := json.Marshal(d.Takers)
	return string(a), string(b), err
}

func (d supplementDetails) supplement(id string, colour int) Supplement {
	return Supplement{
		ID: id, Name: d.Name, Serving: d.Serving, PerDay: d.PerDay, Colour: colour,
		Amounts: d.Amounts, Takers: d.Takers,
	}
}

func updateSupplement(ctx context.Context, t *transaction, args json.RawMessage) (change, error) {
	a, err := decode[struct {
		ID string `json:"id"`
		supplementDetails
	}](args)
	if err != nil {
		return change{}, err
	}
	was, removed, err := readSupplement(ctx, t, a.ID)
	if err != nil {
		return change{}, err
	}
	if removed {
		return change{}, refuse(NotFound)
	}
	if err := a.check(ctx, t); err != nil {
		return change{}, err
	}
	amounts, takers, err := a.encoded()
	if err != nil {
		return change{}, err
	}
	_, err = t.ExecContext(ctx, `UPDATE supplement SET name = ?, serving = ?, per_day = ?, amounts = ?, takers = ?
		WHERE id = ?`, a.Name, a.Serving, a.PerDay, amounts, takers, a.ID)
	if err != nil {
		return change{}, err
	}
	now := a.supplement(a.ID, was.Colour)
	return change{before: was, after: now, changed: !reflect.DeepEqual(was, now)}, nil
}

func removeSupplement(ctx context.Context, t *transaction, args json.RawMessage) (change, error) {
	return setSupplementRemoved(ctx, t, args, true)
}

func restoreSupplement(ctx context.Context, t *transaction, args json.RawMessage) (change, error) {
	return setSupplementRemoved(ctx, t, args, false)
}

// setSupplementRemoved changes nothing when the supplement already is as asked.
func setSupplementRemoved(ctx context.Context, t *transaction, args json.RawMessage, remove bool) (change, error) {
	a, err := decode[struct {
		ID string `json:"id"`
	}](args)
	if err != nil {
		return change{}, err
	}
	s, removed, err := readSupplement(ctx, t, a.ID)
	if err != nil {
		return change{}, err
	}
	if removed == remove {
		return change{}, nil
	}
	if remove {
		_, err = t.ExecContext(ctx, "UPDATE supplement SET removed_at = ? WHERE id = ?",
			t.now.UTC().Format(timeLayout), a.ID)
		return change{before: s, changed: true}, err
	}
	// Another may have been given its colour while it was away; a neutral one may now have one.
	taken := s.Colour == supplementColours
	if !taken {
		if taken, err = colourTaken(ctx, t, s.Colour); err != nil {
			return change{}, err
		}
	}
	if taken {
		if s.Colour, err = freeColour(ctx, t); err != nil {
			return change{}, err
		}
	}
	_, err = t.ExecContext(ctx, "UPDATE supplement SET removed_at = NULL, colour = ? WHERE id = ?", s.Colour, a.ID)
	return change{after: s, changed: true}, err
}

const selectSupplement = "SELECT id, name, serving, per_day, colour, amounts, takers, removed_at IS NOT NULL FROM supplement"

func scanSupplement(row interface{ Scan(...any) error }) (s Supplement, removed bool, err error) {
	var amounts, takers string
	err = row.Scan(&s.ID, &s.Name, &s.Serving, &s.PerDay, &s.Colour, &amounts, &takers, &removed)
	if err != nil {
		return s, false, err
	}
	if err := json.Unmarshal([]byte(amounts), &s.Amounts); err != nil {
		return s, false, err
	}
	return s, removed, json.Unmarshal([]byte(takers), &s.Takers)
}

func readSupplement(ctx context.Context, t *transaction, id string) (Supplement, bool, error) {
	s, removed, err := scanSupplement(t.QueryRowContext(ctx, selectSupplement+" WHERE id = ?", id))
	if errors.Is(err, sql.ErrNoRows) {
		return s, false, refuse(NotFound)
	}
	return s, removed, err
}

func supplementSnapshot(ctx context.Context, t *transaction, s *Snapshot) error {
	rows, err := t.QueryContext(ctx, selectSupplement+" WHERE removed_at IS NULL ORDER BY name COLLATE NOCASE, id")
	if err != nil {
		return err
	}
	defer func() { _ = rows.Close() }()
	s.Supplements = []Supplement{}
	for rows.Next() {
		one, _, err := scanSupplement(rows)
		if err != nil {
			return err
		}
		s.Supplements = append(s.Supplements, one)
	}
	return rows.Err()
}
