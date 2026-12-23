package planner

import (
	"cmp"
	"context"
	"database/sql"
	"encoding/json"
	"maps"
	"math/big"
	"slices"
	"strconv"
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
	shares    []share // of the quantity, in date order
	added     *addition
	open      []purchase // oldest first
}

// share is what one meal asks of a row, in thousandths.
type share struct {
	date  string
	milli *big.Rat
}

// addition is what a person put on the list.
type addition struct {
	name  string
	unit  sql.NullString // null without a number
	words string         // the amount without a number
	toBuy int64          // thousandths; without a number, 1 while wanted
}

// purchase is one tick, as it was made.
type purchase struct {
	id           int64
	row, name    string
	amount       int64          // thousandths, 0 without a number
	unit         sql.NullString // null without a number
	words, list  string
	toAdded      int64 // what of it was for the addition, counted as its toBuy
	item         string
	kitchenAdded sql.NullInt64 // null for an item kept by level
	whole        bool          // all the row asked, into an item kept by level
	madeItem     bool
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
	row := func(key, name string, unit sql.NullString) *shopRow {
		r, ok := all[key]
		if !ok {
			r = &shopRow{key: key, name: name, numbered: unit.Valid}
			if r.numbered {
				r.quantity = inUnit(0, unit.String)
			}
			all[key] = r
		}
		return r
	}
	sums := map[*shopRow]*big.Rat{}
	for _, n := range needs {
		r := row(rowKey(n.name, n.q, n.numbered), n.name, sql.NullString{String: n.q.Unit, Valid: n.numbered})
		switch {
		case !n.numbered:
			if n.text != "" && !slices.Contains(r.texts, n.text) {
				r.texts = append(r.texts, n.text)
			}
		case sums[r] == nil:
			sums[r] = new(big.Rat).Set(n.share)
		default:
			sums[r].Add(sums[r], n.share)
		}
		if n.numbered {
			r.shares = append(r.shares, share{n.date, n.share})
		}
		need := Need{Date: n.date, DishID: n.dishID, DishName: n.dishName}
		if !slices.Contains(r.needs, need) {
			r.needs = append(r.needs, need)
		}
	}

	for r, sum := range sums {
		r.quantity.Milli = toHundredths(sum)
	}

	added, err := t.QueryContext(ctx, "SELECT row_key, name, unit, words, to_buy FROM added_item")
	if err != nil {
		return nil, err
	}
	defer func() { _ = added.Close() }()
	for added.Next() {
		var key string
		var a addition
		if err := added.Scan(&key, &a.name, &a.unit, &a.words, &a.toBuy); err != nil {
			return nil, err
		}
		row(key, a.name, a.unit).added = &a
	}
	if err := added.Err(); err != nil {
		return nil, err
	}

	open, err := t.QueryContext(ctx, `SELECT id, row_key, name, amount, unit, words, list, to_added, kitchen_id,
		kitchen_added, ticked_row, made_item FROM purchase
		WHERE last_needed > (SELECT settled_through FROM household) ORDER BY id`)
	if err != nil {
		return nil, err
	}
	defer func() { _ = open.Close() }()
	for open.Next() {
		var p purchase
		if err := open.Scan(&p.id, &p.row, &p.name, &p.amount, &p.unit, &p.words, &p.list, &p.toAdded, &p.item,
			&p.kitchenAdded, &p.whole, &p.madeItem); err != nil {
			return nil, err
		}
		r := row(p.row, p.name, p.unit)
		r.open = append(r.open, p)
	}
	return all, open.Err()
}

// toHundredths rounds to the nearest hundredth of the base unit, keeping something of what is
// there.
func toHundredths(milli *big.Rat) int64 {
	if milli.Sign() <= 0 {
		return 0
	}
	return max(nearest(milli, 10), 10)
}

// asks is what is still to be bought of a row: what the kitchen lacks of the need, and what is
// left of the addition.
func (s shopping) asks(r *shopRow) (short, left int64) {
	if r.added != nil {
		left = r.added.toBuy
	}
	return s.short(r), left
}

// buys is what to buy of a numbered row that asks this much. An addition is bought as it was typed.
func (r *shopRow) buys(short, left int64) amount.Quantity {
	q := r.quantity
	q.Milli = min(short+left, mostHeld)
	if short > 0 {
		return pack(q)
	}
	return q
}

// listed gives the row as the screens show it, and false when it is not on the list.
func (s shopping) listed(r *shopRow) (ShopRow, bool) {
	short, left := s.asks(r)
	total := short + left
	row := ShopRow{
		Row: r.key, Name: r.name, List: s.list(r),
		Ticked: total == 0, Added: r.added != nil, AddedAmount: r.added.text(), Needs: append([]Need{}, r.needs...),
	}
	if row.Ticked && len(r.open) == 0 {
		return ShopRow{}, false
	}
	if r.numbered {
		if row.Ticked {
			for _, p := range r.open {
				total += p.amount
			}
		}
		q := r.quantity
		q.Milli = min(total, mostHeld)
		row.Amount, row.Unit, _ = strings.Cut(q.String(), " ")
		if row.Buy = q.String(); !row.Ticked {
			row.Buy = r.buys(short, left).String()
		}
		return row, true
	}
	texts := slices.Clone(r.texts)
	if r.added != nil && r.added.words != "" && !slices.Contains(texts, r.added.words) {
		texts = append(texts, r.added.words)
	}
	if len(texts) == 0 && row.Ticked {
		texts = []string{r.open[0].words}
	}
	row.Amount = strings.Join(texts, ", ")
	row.Buy = row.Amount
	return row, true
}

func (s shopping) list(r *shopRow) string {
	if list, ok := s.choices[amount.Key(r.name)]; ok {
		return list
	}
	// A bought row stays where it was bought, whatever that did to the kitchen.
	if len(r.open) > 0 {
		return r.open[len(r.open)-1].list
	}
	place := placeOf(r.name, r.quantity.Unit)
	for _, k := range s.kitchen {
		if k.key == amount.Key(r.name) {
			place = k.place
			break
		}
	}
	if place != PlaceFridge {
		return ListDelivery
	}
	first, err := time.Parse(dateLayout, s.runsShort(r))
	if err == nil && (first.Weekday() >= time.Thursday || first.Weekday() == time.Sunday) {
		return ListTopUp
	}
	return ListMarket
}

// runsShort is the first day whose meals the kitchen does not cover, empty when it covers them all.
func (s shopping) runsShort(r *shopRow) string {
	short := s.short(r)
	if short == 0 {
		return ""
	}
	covered := r.quantity.Milli - short
	sum := new(big.Rat)
	for _, of := range r.shares {
		if sum.Add(sum, of.milli); something(toHundredths(sum) - covered) {
			return of.date
		}
	}
	return r.needs[0].Date
}

// text is what of an addition is still to be bought, as shop.add takes it, and nil for none.
func (a *addition) text() *string {
	if a == nil || a.toBuy == 0 {
		return nil
	}
	text := a.words
	if a.unit.Valid {
		q := inUnit(a.toBuy, a.unit.String)
		text = q.String()
		// Shown to two decimals, it may say more than there is.
		if back, _ := amount.Read(text); back.Milli != q.Milli {
			unit := map[string]string{amount.Mass: "g", amount.Volume: "ml", amount.Other: q.Unit}[q.Family]
			text = strings.TrimSpace(strconv.FormatFloat(float64(q.Milli)/1000, 'f', -1, 64) + " " + unit)
		}
	}
	return &text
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
	// spare is, by row key, what people counted in that unit beyond the needs in it.
	spare   map[string]int64
	choices map[string]string
}

func readShopping(ctx context.Context, t *transaction) (shopping, error) {
	var s shopping
	var err error
	if s.rows, err = shopRows(ctx, t); err != nil {
		return s, err
	}
	if s.kitchen, err = readStock(ctx, t, inKitchen); err != nil {
		return s, err
	}
	s.spare = map[string]int64{}
	for _, k := range s.kitchen {
		s.spare[k.row] += k.milli - k.bought
	}
	for key, r := range s.rows {
		s.spare[key] -= r.quantity.Milli
	}
	s.choices, err = listChoices(ctx, t)
	return s, err
}

// show is a row as a command's result tells it: nil when it is not on the list.
func (s shopping) show(key string) any {
	if r, ok := s.rows[key]; ok {
		if row, listed := s.listed(r); listed {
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
		if row, listed := all.listed(r); listed {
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
		short, left := s.asks(r)
		if short+left == 0 {
			return false, nil
		}
		buys := short + left
		p := purchase{row: r.key, name: r.name, list: s.list(r)}
		if r.numbered {
			seen, ok := amount.Read(a.Amount)
			if !ok || !amount.Comparable(r.quantity, seen) {
				return false, refuse(Invalid)
			}
			if buys = min(r.buys(short, left).Milli, seen.Milli); buys == 0 {
				return false, nil
			}
			p.amount, p.unit = buys, sql.NullString{String: r.quantity.Unit, Valid: true}
		} else {
			listed, _ := s.listed(r)
			p.words = listed.Amount
		}
		p.toAdded = min(max(buys-short, 0), left)
		if err := stockUp(ctx, t, s.kitchen, r, &p, buys >= short+left); err != nil {
			return false, err
		}
		if _, err := t.ExecContext(ctx, "UPDATE added_item SET to_buy = to_buy - ? WHERE row_key = ?",
			p.toAdded, p.row); err != nil {
			return false, err
		}
		day, err := from(ctx, t)
		if err != nil {
			return false, err
		}
		last := day
		if short > 0 {
			last = r.needs[len(r.needs)-1].Date
		}
		_, err = t.ExecContext(ctx, `INSERT INTO purchase (row_key, name, amount, unit, words, list, last_needed,
			ticked_on, to_added, kitchen_id, kitchen_added, ticked_row, made_item)
			VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`, p.row, p.name, p.amount, p.unit, p.words, p.list, last,
			day, p.toAdded, p.item, p.kitchenAdded, p.whole, p.madeItem)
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
	kept := false
	done, err := shopChange(ctx, t, a.Row, func(s shopping) (bool, error) {
		r, ok := s.rows[a.Row]
		if !ok || len(r.open) == 0 {
			var closed bool
			err := t.QueryRowContext(ctx, "SELECT EXISTS (SELECT 1 FROM purchase WHERE row_key = ?)", a.Row).Scan(&closed)
			if err == nil && closed {
				err = refuse(TooLate)
			}
			return false, err
		}
		// Newest first, so that the one that made an item finds it empty.
		for _, p := range slices.Backward(r.open) {
			left, err := putBack(ctx, t, p)
			if err != nil {
				return false, err
			}
			kept = kept || left
		}
		return true, nil
	})
	done.kitchenKept = kept
	return done, err
}

// Addition is what a person put on the list and has not bought yet, with the row it is on.
type Addition struct {
	Amount string
	Row    ShopRow
}

// readFirst refuses to change an addition whose row did not show was, which is null for a caller
// that need not say.
func (s shopping) readFirst(r *shopRow, was *string) error {
	row, listed := s.listed(r)
	shown := strings.TrimSpace(row.Amount + " " + row.Unit)
	if was == nil || !listed || r.added.toBuy == 0 || tidy(*was) == shown {
		return nil
	}
	there := Addition{Amount: r.added.words, Row: row}
	if r.added.unit.Valid {
		there.Amount = inUnit(r.added.toBuy, r.added.unit.String).String()
	}
	return &Refusal{Code: Changed, With: there}
}

func shopAdd(ctx context.Context, t *transaction, args json.RawMessage) (change, error) {
	a, err := decode[struct {
		Name   string  `json:"name"`
		Amount string  `json:"amount"`
		List   string  `json:"list"` // empty leaves the row where it would be
		Was    *string `json:"was"`  // as the row showed it, for a caller to be held to
	}](args)
	if err != nil {
		return change{}, err
	}
	name, text := tidy(a.Name), tidy(a.Amount)
	q, _, numbered := measure(name, text)
	if name == "" || utf8.RuneCountInString(name) > longestItemName || utf8.RuneCountInString(text) > longestItemAmount ||
		numbered && q.Milli == 0 || a.List != "" && !isList(a.List) {
		return change{}, refuse(Invalid)
	}
	key := rowKey(name, q, numbered)
	next := addition{name: name, words: text, toBuy: 1}
	if numbered {
		next = addition{name: name, unit: sql.NullString{String: q.Unit, Valid: true}, toBuy: q.Milli}
	} else {
		// Something asked for in another unit is on the list already.
		s, err := readShopping(ctx, t)
		if err != nil {
			return change{}, err
		}
		if own, _ := s.show(key).(ShopRow); own.Row == "" || own.Ticked {
			for _, other := range slices.Sorted(maps.Keys(s.rows)) {
				row, listed := s.show(other).(ShopRow)
				if listed && !row.Ticked && amount.Key(row.Name) == amount.Key(name) {
					return change{before: row, after: row}, nil
				}
			}
		}
	}
	return shopChange(ctx, t, key, func(s shopping) (bool, error) {
		r, known := s.rows[key]
		if known && r.added != nil && (r.added.toBuy != next.toBuy || r.added.words != next.words) {
			if err := s.readFirst(r, a.Was); err != nil {
				return false, err
			}
		}
		changed := !known || r.added == nil || *r.added != next
		if _, err := t.ExecContext(ctx, `INSERT INTO added_item (row_key, name, unit, words, to_buy)
			VALUES (?, ?, ?, ?, ?) ON CONFLICT (row_key) DO UPDATE SET name = excluded.name, unit = excluded.unit,
			words = excluded.words, to_buy = excluded.to_buy`,
			key, next.name, next.unit, next.words, next.toBuy); err != nil {
			return false, err
		}
		if a.List == "" {
			return changed, nil
		}
		moved, err := chooseList(ctx, t, name, key, a.List, s.choices)
		return changed || moved, err
	})
}

func shopRemove(ctx context.Context, t *transaction, args json.RawMessage) (change, error) {
	a, err := decode[struct {
		Row string  `json:"row"`
		Was *string `json:"was"` // as in shop.add
	}](args)
	if err != nil {
		return change{}, err
	}
	return shopChange(ctx, t, a.Row, func(s shopping) (bool, error) {
		r, ok := s.rows[a.Row]
		if !ok || r.added == nil {
			if s.show(a.Row) != nil {
				return false, refuse(NotRemovable)
			}
			return false, nil
		}
		if err := s.readFirst(r, a.Was); err != nil {
			return false, err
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
