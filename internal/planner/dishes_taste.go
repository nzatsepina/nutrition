package planner

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
)

// setTaste marks a dish for the acting person, or takes their mark away. Before and After are
// their Taste, the mark empty where there is none.
func setTaste(ctx context.Context, t *transaction, args json.RawMessage) (change, error) {
	a, err := decode[struct {
		Dish string  `json:"dish"`
		Mark *string `json:"mark"`
	}](args)
	if err != nil {
		return change{}, err
	}
	now := Taste{Dish: a.Dish}
	if a.Mark != nil {
		now.Mark = *a.Mark
		if now.Mark != MarkLove && now.Mark != MarkFine && now.Mark != MarkNever {
			return change{}, refuse(Invalid)
		}
	}
	if _, err := readDish(ctx, t, a.Dish); err != nil {
		return change{}, err
	}
	was := Taste{Dish: a.Dish}
	err = t.QueryRowContext(ctx, "SELECT mark FROM taste WHERE person_id = ? AND dish_id = ?", t.actor.id, a.Dish).
		Scan(&was.Mark)
	if err != nil && !errors.Is(err, sql.ErrNoRows) {
		return change{}, err
	}
	if was == now {
		return change{before: was, after: now}, nil
	}
	if now.Mark == "" {
		_, err = t.ExecContext(ctx, "DELETE FROM taste WHERE person_id = ? AND dish_id = ?", t.actor.id, a.Dish)
	} else {
		_, err = t.ExecContext(ctx, `INSERT INTO taste (person_id, dish_id, mark) VALUES (?, ?, ?)
			ON CONFLICT (person_id, dish_id) DO UPDATE SET mark = excluded.mark`, t.actor.id, a.Dish, now.Mark)
	}
	return change{before: was, after: now, changed: true}, err
}

// readTastes gives the acting person's own marks.
func readTastes(ctx context.Context, t *transaction) ([]Taste, error) {
	rows, err := t.QueryContext(ctx, "SELECT dish_id, mark FROM taste WHERE person_id = ? ORDER BY dish_id", t.actor.id)
	if err != nil {
		return nil, err
	}
	defer func() { _ = rows.Close() }()
	marks := []Taste{}
	for rows.Next() {
		var m Taste
		if err := rows.Scan(&m.Dish, &m.Mark); err != nil {
			return nil, err
		}
		marks = append(marks, m)
	}
	return marks, rows.Err()
}

// NeverDishes gives the ids of the dishes somebody in the household has marked never, without
// saying who or how many.
func (p *Planner) NeverDishes(ctx context.Context, email string) (map[string]bool, error) {
	var never map[string]bool
	_, err := p.signedIn(ctx, email, func(t *transaction) (bool, error) {
		var err error
		never, err = readNever(ctx, t)
		return false, err
	})
	if err != nil {
		return nil, err
	}
	return never, nil
}

func readNever(ctx context.Context, t *transaction) (map[string]bool, error) {
	rows, err := t.QueryContext(ctx, "SELECT DISTINCT dish_id FROM taste WHERE mark = ?", MarkNever)
	if err != nil {
		return nil, err
	}
	defer func() { _ = rows.Close() }()
	never := map[string]bool{}
	for rows.Next() {
		var id string
		if err := rows.Scan(&id); err != nil {
			return nil, err
		}
		never[id] = true
	}
	return never, rows.Err()
}
