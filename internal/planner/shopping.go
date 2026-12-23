package planner

import (
	"cmp"
	"context"
	"database/sql"
	"encoding/json"
	"math/big"
	"slices"
	"strings"
	"time"
	"unicode/utf8"

	"github.com/nzatsepina/nutrition/internal/amount"
)

var shoppingCommands = map[string]command{
	"shop.tick":   shopTick,
	"shop.untick": shopUntick,
	"shop.add":    shopAdd,
	"shop.remove": shopRemove,
	"shop.move":   shopMove,
}

var shoppingLists = []List{
	{ID: ListMarket, Name: "Open market", Day: "Sat"},
	{ID: ListDelivery, Name: "Delivery cart", Day: "Sun"},
	{ID: ListTopUp, Name: "Top-up cart", Day: "Wed"},
}

const (
	longestItemName   = 100
	longestItemAmount = 50
)

// shopRow is everything known about one row of the list.
type shopRow struct {
	key, name string
	numbered  bool
	quantity  amount.Quantity // the sum of the needs, when numbered
	texts     []string        // the needs' amounts, when not
	needs     []Need
	added     *addition
	open      []purchase // oldest first
}

// addition is what a person put on the list. Its amount includes what has been bought of it and
// can still be unticked.
type addition struct {
	name, amount, unit string
}

// purchase is one tick that can still be undone.
type purchase struct {
	id                            int64
	row, name, amount, unit, list string
	kitchenID, levelBefore        sql.NullString
	unitBefore                    sql.NullString
	kitchenAdded                  sql.NullInt64
	createdItem                   bool
}

func (p purchase) quantity() (amount.Quantity, bool) { return joined(p.amount, p.unit) }

// joined reads an amount kept as its number and unit.
func joined(number, unit string) (amount.Quantity, bool) {
	return amount.Read(number + " " + unit)
}

// from is the first day whose needs are still to be bought.
func from(ctx context.Context, t *transaction) (string, error) {
	var settled string
	if err := t.QueryRowContext(ctx, "SELECT settled_through FROM household").Scan(&settled); err != nil {
		return "", err
	}
	return max(t.today, addDays(settled, 1)), nil
}

// shopRows gathers every row anything is known about, listed or not, by key.
func shopRows(ctx context.Context, t *transaction) (map[string]*shopRow, error) {
	day, err := from(ctx, t)
	if err != nil {
		return nil, err
	}
	needs, err := plannedNeeds(ctx, t, day, forever)
	if err != nil {
		return nil, err
	}
	all := map[string]*shopRow{}
	row := func(key, name string, numbered bool) *shopRow {
		r, ok := all[key]
		if !ok {
			r = &shopRow{key: key, name: name, numbered: numbered}
			all[key] = r
		}
		return r
	}
	sums := map[*shopRow]*big.Rat{}
	for _, n := range needs {
		r := row(rowKey(n.name, n.q, n.numbered), n.name, n.numbered)
		switch {
		case !n.numbered:
			if n.text != "" && !slices.Contains(r.texts, n.text) {
				r.texts = append(r.texts, n.text)
			}
		case sums[r] == nil:
			r.quantity, sums[r] = n.q, new(big.Rat).Set(n.share)
		default:
			sums[r].Add(sums[r], n.share)
		}
		need := Need{Date: n.date, DishID: n.dishID, DishName: n.dishName}
		if !slices.Contains(r.needs, need) {
			r.needs = append(r.needs, need)
		}
	}

	for r, sum := range sums {
		r.quantity.Milli = toHundredths(sum)
	}

	added, err := t.QueryContext(ctx, "SELECT row_key, name, amount, unit FROM added_item")
	if err != nil {
		return nil, err
	}
	defer func() { _ = added.Close() }()
	for added.Next() {
		var key string
		var a addition
		if err := added.Scan(&key, &a.name, &a.amount, &a.unit); err != nil {
			return nil, err
		}
		_, numbered := joined(a.amount, a.unit)
		row(key, a.name, numbered).added = &a
	}
	if err := added.Err(); err != nil {
		return nil, err
	}

	open, err := purchases(ctx, t, "last_needed > (SELECT settled_through FROM household)")
	if err != nil {
		return nil, err
	}
	for _, p := range open {
		_, numbered := p.quantity()
		r := row(p.row, p.name, numbered)
		r.open = append(r.open, p)
	}
	return all, nil
}

func purchases(ctx context.Context, t *transaction, where string, args ...any) ([]purchase, error) {
	rows, err := t.QueryContext(ctx, `SELECT id, row_key, name, amount, unit, list, kitchen_id, kitchen_added,
		level_before, unit_before, created_item FROM purchase WHERE `+where+" ORDER BY id", args...)
	if err != nil {
		return nil, err
	}
	defer func() { _ = rows.Close() }()
	var all []purchase
	for rows.Next() {
		var p purchase
		if err := rows.Scan(&p.id, &p.row, &p.name, &p.amount, &p.unit, &p.list, &p.kitchenID, &p.kitchenAdded,
			&p.levelBefore, &p.unitBefore, &p.createdItem); err != nil {
			return nil, err
		}
		all = append(all, p)
	}
	return all, rows.Err()
}

// toHundredths rounds to the nearest hundredth of the base unit, keeping something of what is
// there.
func toHundredths(milli *big.Rat) int64 {
	if milli.Sign() <= 0 {
		return 0
	}
	return max(nearest(milli, 10), 10)
}

// bought sums what the open purchases of a numbered row took.
func (r *shopRow) bought() (sum amount.Quantity) {
	for i, p := range r.open {
		if q, ok := p.quantity(); ok && i == 0 {
			sum = q
		} else if ok {
			sum, _ = amount.Add(sum, q)
		}
	}
	return sum
}

// outstanding is what is still to be bought: the larger of what the needs and the addition lack.
// A row without numbers is wanted or not, and has no quantity.
func (r *shopRow) outstanding(kitchen []stock) (q amount.Quantity, forNeeds, wanted bool) {
	q = r.quantity
	q.Milli = 0
	if len(r.needs) > 0 {
		short, covered := lacking(kitchen, r.name, r.quantity, r.numbered)
		forNeeds = !covered
		q, wanted = short, forNeeds
	}
	if r.added == nil {
		return q, forNeeds, wanted
	}
	if !r.numbered {
		return q, forNeeds, wanted || len(r.open) == 0
	}
	rest, _ := joined(r.added.amount, r.added.unit)
	rest, _ = amount.Sub(rest, r.bought())
	if len(r.needs) == 0 || rest.Milli > q.Milli {
		q = rest
	}
	return q, forNeeds, q.Milli > 0
}

// listed gives the row as the screens show it, and false when it is not on the list.
func (r *shopRow) listed(kitchen []stock, choices map[string]string) (ShopRow, bool) {
	q, _, wanted := r.outstanding(kitchen)
	if !wanted && len(r.open) == 0 {
		return ShopRow{}, false
	}
	row := ShopRow{
		Row: r.key, Name: r.name, List: r.list(kitchen, choices),
		Ticked: !wanted, Added: r.added != nil, Needs: append([]Need{}, r.needs...),
	}
	switch {
	case r.numbered:
		if !wanted {
			// Purchases that stand for nothing any more make no row of their own.
			if q = r.bought(); q.Milli == 0 {
				return ShopRow{}, false
			}
		}
		row.Amount, row.Unit, _ = strings.Cut(q.String(), " ")
	default:
		texts := slices.Clone(r.texts)
		if r.added != nil && r.added.amount != "" && !slices.Contains(texts, r.added.amount) {
			texts = append(texts, r.added.amount)
		}
		if len(texts) == 0 && len(r.open) > 0 {
			texts = []string{r.open[0].amount}
		}
		row.Amount = strings.Join(texts, ", ")
	}
	return row, true
}

func (r *shopRow) list(kitchen []stock, choices map[string]string) string {
	if list, ok := choices[amount.Key(r.name)]; ok {
		return list
	}
	// A bought row stays where it was bought, whatever that did to the kitchen.
	if len(r.open) > 0 {
		return r.open[len(r.open)-1].list
	}
	for _, s := range kitchen {
		if s.key != amount.Key(r.name) {
			continue
		}
		if s.place != PlaceFridge {
			break
		}
		if len(r.needs) > 0 {
			first, err := time.Parse(dateLayout, r.needs[0].Date)
			if err == nil && (first.Weekday() >= time.Thursday || first.Weekday() == time.Sunday) {
				return ListTopUp
			}
		}
		return ListMarket
	}
	return ListDelivery
}

func listChoices(ctx context.Context, t *transaction) (map[string]string, error) {
	rows, err := t.QueryContext(ctx, "SELECT name_key, list FROM list_choice")
	if err != nil {
		return nil, err
	}
	defer func() { _ = rows.Close() }()
	choices := map[string]string{}
	for rows.Next() {
		var key, list string
		if err := rows.Scan(&key, &list); err != nil {
			return nil, err
		}
		choices[key] = list
	}
	return choices, rows.Err()
}

// shopping is the list as it stands, with what it was worked out from.
type shopping struct {
	rows    map[string]*shopRow
	kitchen []stock
	choices map[string]string
}

func readShopping(ctx context.Context, t *transaction) (shopping, error) {
	var s shopping
	var err error
	if s.rows, err = shopRows(ctx, t); err != nil {
		return s, err
	}
	if s.kitchen, err = readStock(ctx, t); err != nil {
		return s, err
	}
	reserve(s.kitchen, s.rows)
	s.choices, err = listChoices(ctx, t)
	return s, err
}

// show is a row as a command's result tells it: nil when it is not on the list.
func (s shopping) show(key string) any {
	if r, ok := s.rows[key]; ok {
		if row, listed := r.listed(s.kitchen, s.choices); listed {
			return row
		}
	}
	return nil
}

func shoppingSnapshot(ctx context.Context, t *transaction, s *Snapshot) error {
	all, err := readShopping(ctx, t)
	if err != nil {
		return err
	}
	s.Lists = slices.Clone(shoppingLists)
	s.Shop = []ShopRow{}
	for _, r := range all.rows {
		if row, listed := r.listed(all.kitchen, all.choices); listed {
			s.Shop = append(s.Shop, row)
		}
	}
	slices.SortFunc(s.Shop, func(a, b ShopRow) int {
		return cmp.Or(cmp.Compare(amount.Key(a.Name), amount.Key(b.Name)), cmp.Compare(a.Row, b.Row))
	})
	return nil
}

// shopChange reads the list, lets work change the row, and tells the row before and after.
func shopChange(ctx context.Context, t *transaction, key string, work func(shopping) (bool, error)) (change, error) {
	was, err := readShopping(ctx, t)
	if err != nil {
		return change{}, err
	}
	changed, err := work(was)
	if err != nil {
		return change{}, err
	}
	now, err := readShopping(ctx, t)
	if err != nil {
		return change{}, err
	}
	return change{before: was.show(key), after: now.show(key), changed: changed}, nil
}

func shopTick(ctx context.Context, t *transaction, args json.RawMessage) (change, error) {
	a, err := decode[struct {
		Row    string `json:"row"`
		Amount string `json:"amount"` // as the row showed it, number and unit
	}](args)
	if err != nil {
		return change{}, err
	}
	return shopChange(ctx, t, a.Row, func(s shopping) (bool, error) {
		r, ok := s.rows[a.Row]
		if !ok {
			return false, nil
		}
		q, forNeeds, wanted := r.outstanding(s.kitchen)
		if !wanted {
			return false, nil
		}
		p := purchase{row: r.key, name: r.name, list: r.list(s.kitchen, s.choices)}
		if r.numbered {
			seen, ok := amount.Read(a.Amount)
			if !ok || !amount.Comparable(q, seen) {
				return false, refuse(Invalid)
			}
			if q.Milli = min(q.Milli, seen.Milli); q.Milli == 0 {
				return false, nil
			}
			p.amount, p.unit = exact(q)
		} else if listed, _ := r.listed(s.kitchen, s.choices); listed.Amount != "" {
			p.amount = listed.Amount
		}
		if err := stockUp(ctx, t, s.kitchen, &p, q, r.numbered, forNeeds); err != nil {
			return false, err
		}
		day, err := from(ctx, t)
		if err != nil {
			return false, err
		}
		last := day
		if forNeeds {
			last = r.needs[len(r.needs)-1].Date
		}
		_, err = t.ExecContext(ctx, `INSERT INTO purchase (row_key, name, amount, unit, list, last_needed, ticked_on,
			kitchen_id, kitchen_added, level_before, unit_before, created_item)
			VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`, p.row, p.name, p.amount, p.unit, p.list, last, day,
			p.kitchenID, p.kitchenAdded, p.levelBefore, p.unitBefore, p.createdItem)
		return true, err
	})
}

func shopUntick(ctx context.Context, t *transaction, args json.RawMessage) (change, error) {
	a, err := decode[struct {
		Row string `json:"row"`
	}](args)
	if err != nil {
		return change{}, err
	}
	return shopChange(ctx, t, a.Row, func(s shopping) (bool, error) {
		r, ok := s.rows[a.Row]
		if !ok || len(r.open) == 0 {
			var closed bool
			err := t.QueryRowContext(ctx, "SELECT EXISTS (SELECT 1 FROM purchase WHERE row_key = ?)", a.Row).Scan(&closed)
			if err == nil && closed {
				err = refuse(TooLate)
			}
			return false, err
		}
		// Newest first, so each finds the kitchen as its own tick left it.
		for _, p := range slices.Backward(r.open) {
			if err := putBack(ctx, t, p.id); err != nil {
				return false, err
			}
		}
		return true, nil
	})
}

func shopAdd(ctx context.Context, t *transaction, args json.RawMessage) (change, error) {
	a, err := decode[struct {
		Name   string `json:"name"`
		Amount string `json:"amount"`
		List   string `json:"list"` // empty leaves the row where it would be
	}](args)
	if err != nil {
		return change{}, err
	}
	name, text := tidy(a.Name), tidy(a.Amount)
	q, numbered := amount.Read(text)
	if name == "" || utf8.RuneCountInString(name) > longestItemName || utf8.RuneCountInString(text) > longestItemAmount ||
		numbered && q.Milli == 0 || a.List != "" && !isList(a.List) {
		return change{}, refuse(Invalid)
	}
	key := rowKey(name, q, numbered)
	return shopChange(ctx, t, key, func(s shopping) (bool, error) {
		r, known := s.rows[key]
		next := addition{name: name, amount: text}
		if numbered {
			total := q
			// What was just typed is what is left to buy, on top of what is bought already.
			if known {
				if err := unclaim(ctx, t, r); err != nil {
					return false, err
				}
				total, _ = amount.Add(q, r.bought())
			}
			next.amount, next.unit = exact(total)
		} else if known {
			if _, _, wanted := r.outstanding(s.kitchen); !wanted {
				// Without numbers, only closing the purchases asks for the thing again.
				if _, err := t.ExecContext(ctx, `UPDATE purchase SET last_needed =
					(SELECT settled_through FROM household) WHERE row_key = ?
					AND last_needed > (SELECT settled_through FROM household)`, key); err != nil {
					return false, err
				}
			}
		}
		changed := !known || r.added == nil || *r.added != next || (!numbered && len(r.open) > 0)
		if _, err := t.ExecContext(ctx, `INSERT INTO added_item (row_key, name, amount, unit) VALUES (?, ?, ?, ?)
			ON CONFLICT (row_key) DO UPDATE SET name = excluded.name, amount = excluded.amount, unit = excluded.unit`,
			key, next.name, next.amount, next.unit); err != nil {
			return false, err
		}
		if a.List == "" {
			return changed, nil
		}
		moved, err := chooseList(ctx, t, name, key, a.List, s.choices)
		return changed || moved, err
	})
}

// unclaim cuts what a row's purchases count as bought down to the larger of what is needed and what
// was added. The rest was bought for meals that are gone, and would be asked for again on untick.
func unclaim(ctx context.Context, t *transaction, r *shopRow) error {
	var asked amount.Quantity
	if r.added != nil {
		asked, _ = joined(r.added.amount, r.added.unit)
	}
	excess := r.bought()
	excess.Milli -= max(asked.Milli, r.quantity.Milli)
	for i := len(r.open) - 1; i >= 0 && excess.Milli > 0; i-- {
		p := &r.open[i]
		q, ok := p.quantity()
		if !ok {
			continue
		}
		cut := min(q.Milli, excess.Milli)
		q.Milli -= cut
		excess.Milli -= cut
		p.amount, p.unit = exact(q)
		if _, err := t.ExecContext(ctx, "UPDATE purchase SET amount = ?, unit = ? WHERE id = ?",
			p.amount, p.unit, p.id); err != nil {
			return err
		}
	}
	return nil
}

func shopRemove(ctx context.Context, t *transaction, args json.RawMessage) (change, error) {
	a, err := decode[struct {
		Row string `json:"row"`
	}](args)
	if err != nil {
		return change{}, err
	}
	return shopChange(ctx, t, a.Row, func(s shopping) (bool, error) {
		if r, ok := s.rows[a.Row]; !ok || r.added == nil {
			if s.show(a.Row) != nil {
				return false, refuse(NotRemovable)
			}
			return false, nil
		}
		_, err := t.ExecContext(ctx, "DELETE FROM added_item WHERE row_key = ?", a.Row)
		return true, err
	})
}

func shopMove(ctx context.Context, t *transaction, args json.RawMessage) (change, error) {
	a, err := decode[struct {
		Row  string `json:"row"`
		List string `json:"list"`
	}](args)
	if err != nil {
		return change{}, err
	}
	if !isList(a.List) {
		return change{}, refuse(Invalid)
	}
	return shopChange(ctx, t, a.Row, func(s shopping) (bool, error) {
		if s.show(a.Row) == nil {
			return false, refuse(NotFound)
		}
		return chooseList(ctx, t, s.rows[a.Row].name, a.Row, a.List, s.choices)
	})
}

func isList(id string) bool {
	return slices.ContainsFunc(shoppingLists, func(l List) bool { return l.ID == id })
}

// chooseList remembers the list for the name, and keeps the row's purchases on it.
func chooseList(ctx context.Context, t *transaction, name, key, list string, choices map[string]string) (bool, error) {
	if _, err := t.ExecContext(ctx, "UPDATE purchase SET list = ? WHERE row_key = ?", list, key); err != nil {
		return false, err
	}
	_, err := t.ExecContext(ctx, `INSERT INTO list_choice (name_key, list) VALUES (?, ?)
		ON CONFLICT (name_key) DO UPDATE SET list = excluded.list`, amount.Key(name), list)
	return choices[amount.Key(name)] != list, err
}
