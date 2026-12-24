package planner

import (
	"cmp"
	"context"
	"crypto/rand"
	"database/sql"
	"encoding/json"
	"errors"
	"maps"
	"reflect"
	"regexp"
	"slices"
	"strings"
	"unicode/utf8"
)

const (
	longestDishName   = 120
	longestOneLine    = 200
	longestIngredient = 120
	longestAmount     = 60
	longestStep       = 2000
	longestVitamin    = 40
	mostIngredients   = 100
	mostSteps         = 100
	mostVitamins      = 60
	mostServes        = 100
	mostCookMin       = 10_000
	mostFigure        = 1_000_000
)

var dishID = regexp.MustCompile(`^[A-Za-z0-9_-]{1,64}$`)

// The two claude commands are not ones the page may send: figures they give are estimates, and
// a name the household has is not made twice.
var dishCommands = map[string]command{
	"dish.create":        createDish(false),
	"claude.dish.create": createDish(true),
	"dish.update":        updateDish(false),
	"claude.dish.update": updateDish(true),
	"dish.remove":        removeDish(true),
	"dish.restore":       removeDish(false),
	"taste.set":          setTaste,
}

// given is an argument that may be left out, which is not the same as given as null.
type given[T any] struct {
	set   bool
	value T
}

func (g *given[T]) UnmarshalJSON(b []byte) error {
	g.set = true
	return json.Unmarshal(b, &g.value)
}

func (g given[T]) apply(to *T) {
	if g.set {
		*to = g.value
	}
}

// ingredient refuses fields it does not know, which the decoder of an argument given or not
// would let through.
type ingredient Ingredient

func (i *ingredient) UnmarshalJSON(b []byte) error {
	v, err := decode[Ingredient](b)
	*i = ingredient(v)
	return err
}

type dishArgs struct {
	ID string `json:"id"`
	dishFields
}

// dishFields are the parts of a dish a command may give.
type dishFields struct {
	Name        given[string]             `json:"name"`
	OneLine     given[string]             `json:"oneLine"`
	Serves      given[*int]               `json:"serves"`
	CookMin     given[*int]               `json:"cookMin"`
	Kcal        given[*float64]           `json:"kcal"`
	Protein     given[*float64]           `json:"protein"`
	Fibre       given[*float64]           `json:"fibre"`
	Fat         given[*float64]           `json:"fat"`
	Carb        given[*float64]           `json:"carb"`
	Vitamins    given[map[string]float64] `json:"vitamins"`
	Ingredients given[[]ingredient]       `json:"ingredients"`
	Steps       given[[]string]           `json:"steps"`
	Suits       given[[]string]           `json:"suits"`
}

// applyTo writes what was given onto the dish, tidied, and refuses a dish the rules cannot keep.
func (a dishFields) applyTo(d *Dish) error {
	a.Name.apply(&d.Name)
	a.OneLine.apply(&d.OneLine)
	a.Serves.apply(&d.Serves)
	a.CookMin.apply(&d.CookMin)
	a.Kcal.apply(&d.Kcal)
	a.Protein.apply(&d.Protein)
	a.Fibre.apply(&d.Fibre)
	a.Fat.apply(&d.Fat)
	a.Carb.apply(&d.Carb)
	a.Vitamins.apply(&d.Vitamins)
	a.Steps.apply(&d.Steps)
	a.Suits.apply(&d.Suits)
	if a.Ingredients.set {
		d.Ingredients = nil
		for _, i := range a.Ingredients.value {
			d.Ingredients = append(d.Ingredients, Ingredient(i))
		}
	}

	ok := true
	text := func(s string, least, most int) {
		n := utf8.RuneCountInString(s)
		ok = ok && n >= least && n <= most
	}
	figure := func(v float64) { ok = ok && v >= 0 && v <= mostFigure }

	d.Name, d.OneLine = oneSpaced(d.Name), oneSpaced(d.OneLine)
	text(d.Name, 1, longestDishName)
	text(d.OneLine, 0, longestOneLine)
	ok = ok && (d.Serves == nil || *d.Serves >= 1 && *d.Serves <= mostServes)
	ok = ok && (d.CookMin == nil || *d.CookMin >= 0 && *d.CookMin <= mostCookMin)
	for _, v := range figures(d) {
		if v != nil {
			figure(*v)
		}
	}
	ok = ok && len(d.Vitamins) <= mostVitamins
	for key, v := range d.Vitamins {
		text(key, 1, longestVitamin)
		figure(v)
	}
	ingredients := []Ingredient{}
	for _, i := range d.Ingredients {
		i = Ingredient{Name: oneSpaced(i.Name), Amount: strings.TrimSpace(i.Amount)}
		if i == (Ingredient{}) {
			continue
		}
		text(i.Name, 1, longestIngredient)
		text(i.Amount, 0, longestAmount)
		ingredients = append(ingredients, i)
	}
	steps := []string{}
	for _, s := range d.Steps {
		if s = strings.TrimSpace(s); s != "" {
			text(s, 1, longestStep)
			steps = append(steps, s)
		}
	}
	for _, s := range d.Suits {
		ok = ok && slices.Contains(slots, s)
	}
	ok = ok && len(ingredients) <= mostIngredients && len(steps) <= mostSteps
	if !ok {
		return refuse(Invalid)
	}
	d.Ingredients, d.Steps, d.Suits = ingredients, steps, inSlotOrder(d.Suits)
	if d.Vitamins == nil {
		d.Vitamins = map[string]float64{}
	}
	return nil
}

// stillHolds refuses with Changed when the dish no longer has what a form opened on, tidied as
// the saved value was.
func (a dishFields) stillHolds(d *Dish) error {
	then := *d
	if err := a.applyTo(&then); err != nil {
		return err
	}
	if !reflect.DeepEqual(d, &then) {
		return refuse(Changed)
	}
	return nil
}

// wasOnlyOfSent refuses a "was" naming a field the command does not send.
func wasOnlyOfSent(args json.RawMessage) error {
	var sent map[string]json.RawMessage
	var a struct {
		Was map[string]json.RawMessage `json:"was"`
	}
	if err := errors.Join(json.Unmarshal(args, &sent), json.Unmarshal(args, &a)); err != nil {
		return refuse(Invalid)
	}
	for field := range a.Was {
		if _, ok := sent[field]; !ok {
			return refuse(Invalid)
		}
	}
	return nil
}

func oneSpaced(s string) string { return strings.Join(strings.Fields(s), " ") }

func inSlotOrder(some []string) []string {
	ordered := []string{}
	for _, slot := range slots {
		if slices.Contains(some, slot) {
			ordered = append(ordered, slot)
		}
	}
	return ordered
}

func figures(d *Dish) [5]*float64 { return [5]*float64{d.Kcal, d.Protein, d.Fibre, d.Fat, d.Carb} }

func sameFigure(a, b *float64) bool {
	return a == nil && b == nil || a != nil && b != nil && *a == *b
}

func sameFigures(a, b *Dish) bool {
	before, after := figures(a), figures(b)
	return slices.EqualFunc(before[:], after[:], sameFigure)
}

// gaveFigure reports whether now has a figure that was did not: taking one out gives none.
func gaveFigure(was, now *Dish) bool {
	before := figures(was)
	for i, v := range figures(now) {
		if v != nil && !sameFigure(before[i], v) {
			return true
		}
	}
	return false
}

// estimate marks the figures for what they are once a command has changed them. Only Claude gives
// vitamins, so while a dish has any a person's figures do not take the mark away.
func estimate(d, was *Dish, byClaude bool) {
	switch {
	case figures(d) == [5]*float64{} && len(d.Vitamins) == 0:
		d.Estimated = false
	case byClaude && (gaveFigure(was, d) || len(d.Vitamins) > 0 && !maps.Equal(was.Vitamins, d.Vitamins)):
		d.Estimated = true
	case !byClaude && !sameFigures(was, d):
		d.Estimated = was.Estimated && len(d.Vitamins) > 0
	}
}

func createDish(byClaude bool) command {
	return func(ctx context.Context, t *transaction, args json.RawMessage) (change, error) {
		a, err := decode[dishArgs](args)
		if err != nil {
			return change{}, err
		}
		d := Dish{ID: a.ID, NewToYou: byClaude}
		if err := a.applyTo(&d); err != nil {
			return change{}, err
		}
		estimate(&d, &Dish{}, byClaude)

		all, err := readDishes(ctx, t)
		if err != nil {
			return change{}, err
		}
		if d.ID == "" {
			d.ID = rand.Text()
		} else if !dishID.MatchString(d.ID) || slices.ContainsFunc(all, func(o Dish) bool { return o.ID == d.ID }) {
			return change{}, refuse(Invalid)
		}
		if byClaude {
			// SQLite folds the case of ASCII only.
			for _, o := range all {
				if !o.Removed && strings.EqualFold(o.Name, d.Name) {
					return change{}, &Refusal{Code: Exists, With: &o}
				}
			}
		}
		if err := writeDish(ctx, t, &d); err != nil {
			return change{}, err
		}
		if byClaude {
			_, err = t.ExecContext(ctx, "UPDATE dish SET added_by_claude = 1 WHERE id = ?", d.ID)
		}
		return change{after: &d, changed: true}, err
	}
}

func updateDish(byClaude bool) command {
	return func(ctx context.Context, t *transaction, args json.RawMessage) (change, error) {
		a, err := decode[struct {
			dishArgs
			Was *dishFields `json:"was"`
		}](args)
		if err != nil {
			return change{}, err
		}
		if err := wasOnlyOfSent(args); err != nil {
			return change{}, err
		}
		was, err := readDish(ctx, t, a.ID)
		if err != nil {
			return change{}, err
		}
		if a.Was != nil {
			if err := a.Was.stillHolds(was); err != nil {
				return change{}, err
			}
		}
		d := *was
		if err := a.applyTo(&d); err != nil {
			return change{}, err
		}
		estimate(&d, was, byClaude)
		before, err := json.Marshal(was)
		if err != nil {
			return change{}, err
		}
		after, err := json.Marshal(&d)
		if err != nil {
			return change{}, err
		}
		done := change{before: was, after: &d, changed: string(before) != string(after)}
		return done, writeDish(ctx, t, &d)
	}
}

// removeDish hides a dish, or brings it back. Meals that hold it keep it either way.
func removeDish(remove bool) command {
	return func(ctx context.Context, t *transaction, args json.RawMessage) (change, error) {
		a, err := decode[struct {
			ID string `json:"id"`
		}](args)
		if err != nil {
			return change{}, err
		}
		was, err := readDish(ctx, t, a.ID)
		if err != nil {
			return change{}, err
		}
		d := *was
		d.Removed = remove
		if was.Removed == remove {
			return change{before: was, after: &d}, nil
		}
		var at any
		if remove {
			at = t.now.UTC().Format(timeLayout)
		}
		_, err = t.ExecContext(ctx, "UPDATE dish SET removed_at = ? WHERE id = ?", at, d.ID)
		return change{before: was, after: &d, changed: true}, err
	}
}

// writeDish stores all of a dish but whether it is removed.
func writeDish(ctx context.Context, t *transaction, d *Dish) error {
	var lists [4][]byte
	for i, v := range []any{d.Vitamins, d.Ingredients, d.Steps, d.Suits} {
		var err error
		if lists[i], err = json.Marshal(v); err != nil {
			return err
		}
	}
	_, err := t.ExecContext(ctx, `INSERT INTO dish (id, name, one_line, serves, cook_min,
			kcal, protein, fibre, fat, carb, estimated, vitamins, ingredients, steps, suits)
		VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
		ON CONFLICT (id) DO UPDATE SET name = excluded.name, one_line = excluded.one_line,
			serves = excluded.serves, cook_min = excluded.cook_min, kcal = excluded.kcal,
			protein = excluded.protein, fibre = excluded.fibre, fat = excluded.fat, carb = excluded.carb,
			estimated = excluded.estimated, vitamins = excluded.vitamins,
			ingredients = excluded.ingredients, steps = excluded.steps, suits = excluded.suits`,
		d.ID, d.Name, d.OneLine, d.Serves, d.CookMin, d.Kcal, d.Protein, d.Fibre, d.Fat, d.Carb, d.Estimated,
		string(lists[0]), string(lists[1]), string(lists[2]), string(lists[3]))
	return err
}

const selectDishes = `SELECT id, name, one_line, serves, cook_min, kcal, protein, fibre, fat, carb,
	estimated, vitamins, ingredients, steps, suits, removed_at IS NOT NULL,
	added_by_claude AND NOT EXISTS (SELECT 1 FROM meal WHERE meal.dish_id = dish.id AND meal.date < ?)
	FROM dish`

func scanDish(r interface{ Scan(...any) error }) (Dish, error) {
	var d Dish
	var vitamins, ingredients, steps, suits []byte
	err := r.Scan(&d.ID, &d.Name, &d.OneLine, &d.Serves, &d.CookMin, &d.Kcal, &d.Protein, &d.Fibre, &d.Fat, &d.Carb,
		&d.Estimated, &vitamins, &ingredients, &steps, &suits, &d.Removed, &d.NewToYou)
	if err != nil {
		return Dish{}, err
	}
	return d, errors.Join(json.Unmarshal(vitamins, &d.Vitamins), json.Unmarshal(ingredients, &d.Ingredients),
		json.Unmarshal(steps, &d.Steps), json.Unmarshal(suits, &d.Suits))
}

// readDish gives a dish, removed or not, or refuses with NotFound.
func readDish(ctx context.Context, t *transaction, id string) (*Dish, error) {
	d, err := scanDish(t.QueryRowContext(ctx, selectDishes+" WHERE id = ?", t.today, id))
	if errors.Is(err, sql.ErrNoRows) {
		return nil, refuse(NotFound)
	}
	if err != nil {
		return nil, err
	}
	return &d, nil
}

// readDishes gives every dish, the removed ones too, in name order, then id.
func readDishes(ctx context.Context, t *transaction) ([]Dish, error) {
	rows, err := t.QueryContext(ctx, selectDishes, t.today)
	if err != nil {
		return nil, err
	}
	defer func() { _ = rows.Close() }()
	all := []Dish{}
	for rows.Next() {
		d, err := scanDish(rows)
		if err != nil {
			return nil, err
		}
		all = append(all, d)
	}
	slices.SortFunc(all, func(a, b Dish) int {
		return cmp.Or(strings.Compare(strings.ToLower(a.Name), strings.ToLower(b.Name)), strings.Compare(a.ID, b.ID))
	})
	return all, rows.Err()
}

func dishSnapshot(ctx context.Context, t *transaction, s *Snapshot) error {
	all, err := readDishes(ctx, t)
	if err != nil {
		return err
	}
	used := map[string]bool{}
	for _, day := range s.Days {
		for _, m := range day.Meals {
			used[m.Dish] = true
		}
	}
	for _, e := range s.Eaten { // the asker's own records only
		if e.Dish != nil {
			used[*e.Dish] = true
		}
		if e.Planned != nil {
			used[e.Planned.Dish] = true
		}
	}
	s.Dishes = slices.DeleteFunc(all, func(d Dish) bool { return d.Removed && !used[d.ID] })
	s.Taste, err = readTastes(ctx, t)
	return err
}
