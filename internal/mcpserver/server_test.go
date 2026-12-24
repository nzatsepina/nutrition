package mcpserver

import (
	"bytes"
	"context"
	"encoding/json"
	"io"
	"io/fs"
	"log/slog"
	"maps"
	"net/http"
	"net/http/httptest"
	"os"
	"reflect"
	"regexp"
	"slices"
	"strconv"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"github.com/modelcontextprotocol/go-sdk/mcp"

	"github.com/nzatsepina/nutrition/app"
	"github.com/nzatsepina/nutrition/internal/access"
	"github.com/nzatsepina/nutrition/internal/devaccess"
	"github.com/nzatsepina/nutrition/internal/planner"
	"github.com/nzatsepina/nutrition/internal/store"
	"github.com/nzatsepina/nutrition/internal/web"
)

const (
	team = "example.cloudflareaccess.com"
	alex = "alex@example.com"
	sam  = "sam@example.com"
)

var (
	audiences = map[access.Part]string{access.Site: strings.Repeat("a", 64), access.MCP: strings.Repeat("c", 64)}
	signIn    *devaccess.Access
)

// The app's checker has no way to fetch keys but the default transport.
func TestMain(m *testing.M) {
	var err error
	if signIn, err = devaccess.New(team, audiences); err != nil {
		panic(err)
	}
	http.DefaultTransport = &routed{keys: signIn, rest: http.DefaultTransport}
	os.Exit(m.Run())
}

// routed sends the checker's request for keys to the stand-in, and a test's own to its server.
type routed struct{ keys, rest http.RoundTripper }

func (t *routed) RoundTrip(r *http.Request) (*http.Response, error) {
	if r.URL.Host == team {
		return t.keys.RoundTrip(r)
	}
	return t.rest.RoundTrip(r)
}

type logBuffer struct {
	mu sync.Mutex
	b  bytes.Buffer
}

func (l *logBuffer) Write(p []byte) (int, error) {
	l.mu.Lock()
	defer l.mu.Unlock()
	return l.b.Write(p)
}

func (l *logBuffer) String() string {
	l.mu.Lock()
	defer l.mu.Unlock()
	return l.b.String()
}

// home is the whole site with Claude's part, at noon on a Wednesday.
type home struct {
	t       *testing.T
	url     string
	planner *planner.Planner
	log     *logBuffer

	mu    sync.Mutex
	clock time.Time
}

func newHome(t *testing.T) *home {
	t.Helper()
	db, err := store.Open(context.Background(), t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = db.Close() })
	h := &home{t: t, log: &logBuffer{}, clock: time.Date(2030, 3, 13, 12, 0, 0, 0, time.UTC)}
	h.planner = planner.New(db, func() time.Time {
		h.mu.Lock()
		defer h.mu.Unlock()
		return h.clock
	})
	log := slog.New(slog.NewTextHandler(h.log, nil))
	site := web.New(app.Files, access.New(team, audiences), log, web.Handlers{MCP: New(h.planner, log)})
	s := httptest.NewServer(signIn.Front(site, alex))
	t.Cleanup(s.Close)
	h.url = s.URL + "/mcp"
	return h
}

// page makes a change as the screens would.
func (h *home) page(email, typ, args string) planner.Result {
	h.t.Helper()
	r, err := h.planner.Do(h.t.Context(), email, planner.Command{ID: "page-" + strconv.FormatInt(ids.Add(1), 10), Type: typ, Args: json.RawMessage(args)})
	if err != nil {
		h.t.Fatalf("%s %s: %v", typ, args, err)
	}
	return r
}

var ids atomic.Int64

// dish adds one as the screens would, and gives its id.
func (h *home) dish(id, fields string) string {
	h.t.Helper()
	h.page(alex, "dish.create", `{"id":"`+id+`",`+fields+`}`)
	return id
}

type asSomebody struct{ email string }

func (a asSomebody) RoundTrip(r *http.Request) (*http.Response, error) {
	r = r.Clone(r.Context())
	r.Header.Set(devaccess.EmailHeader, a.email)
	return http.DefaultTransport.RoundTrip(r)
}

type claude struct {
	t *testing.T
	*mcp.ClientSession
}

func (h *home) claude(email string) claude {
	h.t.Helper()
	client := mcp.NewClient(&mcp.Implementation{Name: "test", Version: "1"}, nil)
	cs, err := client.Connect(h.t.Context(), &mcp.StreamableClientTransport{
		Endpoint: h.url, HTTPClient: &http.Client{Transport: asSomebody{email}},
	}, nil)
	if err != nil {
		h.t.Fatal(err)
	}
	h.t.Cleanup(func() { _ = cs.Close() })
	return claude{h.t, cs}
}

// raw calls a tool and gives the text of its answer.
func (c claude) raw(tool string, args any) (text string, failed bool) {
	c.t.Helper()
	res, err := c.CallTool(c.t.Context(), &mcp.CallToolParams{Name: tool, Arguments: args})
	if err != nil {
		c.t.Fatalf("%s: %v", tool, err)
	}
	var all strings.Builder
	for _, content := range res.Content {
		all.WriteString(content.(*mcp.TextContent).Text)
	}
	structured, err := json.Marshal(res.StructuredContent)
	if err != nil {
		c.t.Fatal(err)
	}
	if res.StructuredContent != nil && !sameJSON(structured, []byte(all.String())) {
		c.t.Errorf("%s: the two forms of the answer differ: %s and %s", tool, structured, all.String())
	}
	return all.String(), res.IsError
}

func sameJSON(a, b []byte) bool {
	var x, y any
	if json.Unmarshal(a, &x) != nil || json.Unmarshal(b, &y) != nil {
		return false
	}
	one, _ := json.Marshal(x)
	two, _ := json.Marshal(y)
	return bytes.Equal(one, two)
}

// ok calls a tool that must succeed, and decodes its answer into out.
func (c claude) ok(tool string, args any, out any) {
	c.t.Helper()
	text, failed := c.raw(tool, args)
	if failed {
		c.t.Fatalf("%s %v refused: %s", tool, args, text)
	}
	if out != nil {
		reflect.ValueOf(out).Elem().SetZero()
		if err := json.Unmarshal([]byte(text), out); err != nil {
			c.t.Fatalf("%s: %v in %s", tool, err, text)
		}
	}
}

type refused struct {
	Error struct {
		Code    string
		Message string
		Dish    *planner.Dish
		Record  *planner.Eaten
	}
}

func (c claude) refused(tool string, args any, code string) refused {
	c.t.Helper()
	text, failed := c.raw(tool, args)
	var r refused
	if err := json.Unmarshal([]byte(text), &r); !failed || err != nil || r.Error.Code != code || r.Error.Message == "" {
		c.t.Errorf("%s %v: %s, want the refusal %s", tool, args, text, code)
	}
	return r
}

type args = map[string]any

type dayAnswer struct {
	Date, Weekday string
	Meals         []struct {
		Slot string
		Dish struct {
			ID, Name           string
			SomeoneMarkedNever bool
		}
	}
	Totals planner.Totals
}

func (d dayAnswer) dish(slot string) string {
	for _, m := range d.Meals {
		if m.Slot == slot {
			return m.Dish.ID
		}
	}
	return ""
}

type weekAnswer struct {
	Today string
	Days  []dayAnswer
}

type change[T any] struct {
	Before, After T
	Note          string
}

func (h *home) threeDishes() (porridge, soup, salad string) {
	h.t.Helper()
	porridge = h.dish("porridge", `"name":"Porridge","kcal":300,"suits":["breakfast"],"ingredients":[{"name":"Oats","amount":"50 g"}]`)
	soup = h.dish("soup", `"name":"Soup","kcal":500,"protein":20,"suits":["main"],"ingredients":[{"name":"Lentils","amount":"100 g"}]`)
	salad = h.dish("salad", `"name":"Salad","kcal":200,"suits":["other"]`)
	return porridge, soup, salad
}

func TestPlanningTheRestOfTheWeekByTalking(t *testing.T) {
	t.Parallel()
	h := newHome(t)
	_, soup, _ := h.threeDishes()
	h.page(alex, "meal.put", `{"date":"2030-03-14","slot":"main","dish":"soup","was":null}`)
	h.page(alex, "kitchen.create", `{"name":"Spinach","place":"fridge","kind":"count","amount":200,"unit":"g"}`)
	c := h.claude(alex)

	var this, last weekAnswer
	c.ok("read_week", args{"week": "this"}, &this)
	c.ok("read_week", args{"week": "last"}, &last)
	if this.Today != "2030-03-13" || len(this.Days) != 7 || this.Days[0].Date != "2030-03-11" || last.Days[0].Date != "2030-03-04" {
		t.Fatalf("weeks: today %s, %+v, %+v", this.Today, this.Days, last.Days)
	}
	thursday := this.Days[3]
	if thursday.Weekday != "Thursday" || thursday.dish("main") != soup || thursday.Totals.Kcal != 500 {
		t.Fatalf("Thursday: %+v", thursday)
	}
	var kitchen struct{ Items []planner.KitchenItem }
	c.ok("get_kitchen", nil, &kitchen)
	if len(kitchen.Items) != 1 || kitchen.Items[0].Name != "Spinach" {
		t.Fatalf("kitchen: %+v", kitchen.Items)
	}

	var added change[*planner.Dish]
	c.ok("add_dish", args{"name": "Spinach curry", "kcal": 600, "suits": []string{"main"},
		"ingredients": []args{{"name": "Spinach", "amount": "200 g"}, {"name": "Rice", "amount": "150 g"}}}, &added)
	if added.Before != nil || added.After == nil || added.After.ID == "" || !added.After.Estimated {
		t.Fatalf("added: %+v", added)
	}
	curry := added.After.ID

	// Putting over a planned meal is refused and says what is there.
	r := c.refused("put_meal", args{"date": "2030-03-14", "slot": "main", "dish": curry}, "changed")
	if r.Error.Dish == nil || r.Error.Dish.ID != soup {
		t.Errorf("the refusal does not say what is planned: %+v", r)
	}
	var replaced change[planner.Placed]
	c.ok("replace_meal", args{"date": "2030-03-14", "slot": "main", "dish": curry, "replaces": soup}, &replaced)
	if replaced.Before.Dish == nil || replaced.Before.Dish.ID != soup || replaced.After.Dish == nil || replaced.After.Dish.ID != curry {
		t.Errorf("replaced: %+v", replaced)
	}

	var filled change[[]planner.Placed]
	c.ok("fill_empty_days", args{"dates": []string{"2030-03-14", "2030-03-15", "2030-03-16", "2030-03-17"}}, &filled)
	if len(filled.Before) != 0 || len(filled.After) != 9 || filled.After[0].Date != "2030-03-15" {
		t.Errorf("filled: %+v", filled)
	}

	var bought change[*planner.ShopRow]
	c.ok("add_shopping_item", args{"name": "Bread", "amount": "1"}, &bought)
	if bought.Before != nil || bought.After == nil || !bought.After.Added {
		t.Errorf("added to the list: %+v", bought)
	}
	var list struct {
		Lists []planner.List
		Rows  []planner.ShopRow
	}
	c.ok("get_shopping_list", nil, &list)
	names, amounts := map[string]bool{}, map[string]string{}
	for _, row := range list.Rows {
		names[row.Name] = true
		amounts[row.Name] = row.Amount + " " + row.Unit
	}
	if len(list.Lists) != 3 || !names["Bread"] || !names["Rice"] || amounts["Spinach"] != "200 g" {
		t.Errorf("the list: %+v", list)
	}
}

func TestEveryKindOfChangeAnswersWithBeforeAndAfter(t *testing.T) {
	t.Parallel()
	h := newHome(t)
	_, soup, _ := h.threeDishes()
	h.page(alex, "meal.put", `{"date":"2030-03-14","slot":"main","dish":"soup","was":null}`)
	c := h.claude(alex)

	var dish change[*planner.Dish]
	c.ok("edit_dish", args{"id": soup, "name": "Red soup", "was": args{"name": "Soup"}}, &dish)
	if dish.Before.Name != "Soup" || dish.After.Name != "Red soup" || *dish.After.Kcal != 500 {
		t.Errorf("edit_dish: %+v", dish)
	}
	c.ok("remove_dish", args{"id": soup}, &dish)
	if dish.Before.Removed || !dish.After.Removed {
		t.Errorf("remove_dish: %+v", dish)
	}

	var meal change[planner.Placed]
	c.ok("remove_meal", args{"date": "2030-03-14", "slot": "main", "dish": soup}, &meal)
	if meal.Before.Dish == nil || meal.Before.Dish.ID != soup || meal.After.Dish != nil {
		t.Errorf("remove_meal: %+v", meal)
	}
	c.ok("put_meal", args{"date": "2030-03-14", "slot": "other", "dish": "salad"}, &meal)
	if meal.Before.Dish != nil || meal.After.Dish == nil || meal.After.Dish.ID != "salad" {
		t.Errorf("put_meal: %+v", meal)
	}

	var row change[*planner.ShopRow]
	c.ok("add_shopping_item", args{"name": "Milk", "amount": "2 l", "list": "market"}, &row)
	milk := row.After.Row
	c.ok("move_shopping_item", args{"row": milk, "list": "topup"}, &row)
	if row.Before == nil || row.After == nil || row.Before.List != "market" || row.After.List != "topup" || row.Note != "" {
		t.Errorf("move: %+v", row)
	}
	c.ok("move_shopping_item", args{"row": milk, "list": "topup"}, &row)
	if row.Note == "" {
		t.Errorf("a move to the list it is on does not say nothing changed: %+v", row)
	}
	c.refused("move_shopping_item", args{"row": milk, "list": "cellar"}, "invalid")
	c.refused("move_shopping_item", args{"row": "nothing", "list": "market"}, "not-found")
	c.ok("tick_shopping_item", args{"row": milk, "amount": "2 l"}, &row)
	if row.Before.Ticked || !row.After.Ticked {
		t.Errorf("tick: %+v", row)
	}
	c.ok("untick_shopping_item", args{"row": milk}, &row)
	if !row.Before.Ticked || row.After.Ticked {
		t.Errorf("untick: %+v", row)
	}
	c.ok("untick_shopping_item", args{"row": milk}, &row)
	if row.After == nil || row.Note == "" || strings.Contains(row.Note, "no such row") {
		t.Errorf("a second untick is not told as what it is: %+v", row)
	}
	c.ok("remove_shopping_item", args{"row": milk, "was": "2 l"}, &row)
	if row.Before == nil || row.After != nil || row.Note != "" {
		t.Errorf("remove_shopping_item: %+v", row)
	}
	c.ok("tick_shopping_item", args{"row": milk, "amount": "2 l"}, &row)
	if row.Before != nil || row.After != nil || row.Note == "" {
		t.Errorf("a tick on a row that has gone does not say nothing changed: %+v", row)
	}

	var item change[*planner.KitchenItem]
	c.ok("add_kitchen_item", args{"name": "Flour", "place": "pantry", "kind": "count", "amount": 2, "unit": "kg"}, &item)
	if item.Before != nil || item.After == nil || *item.After.Amount != 2 {
		t.Fatalf("add_kitchen_item: %+v", item)
	}
	flour := item.After.ID
	c.ok("change_kitchen_item", args{"id": flour, "amount": 1.5, "was": 2, "wasUnit": "kg"}, &item)
	if *item.Before.Amount != 2 || *item.After.Amount != 1.5 || item.After.Place != "pantry" {
		t.Errorf("change_kitchen_item: %+v", item)
	}
	// Typed over an amount somebody else has changed since.
	c.refused("change_kitchen_item", args{"id": flour, "amount": 3, "was": 2, "wasUnit": "kg"}, "changed")
	c.ok("change_kitchen_item", args{"id": flour, "amount": 1.5, "was": 1.5, "wasUnit": "kg"}, &item)
	if item.Note == "" {
		t.Errorf("a change to what is already so does not say so: %+v", item)
	}
	c.refused("change_kitchen_item", args{"id": flour, "level": "little"}, "invalid")
	c.ok("remove_kitchen_item", args{"id": flour}, &item)
	if item.Before == nil || item.After != nil {
		t.Errorf("remove_kitchen_item: %+v", item)
	}

	var taste change[planner.Taste]
	c.ok("set_taste", args{"dish": "salad", "mark": "love"}, &taste)
	if taste.Before.Mark != "" || taste.After.Mark != "love" {
		t.Errorf("set_taste: %+v", taste)
	}
	c.ok("set_taste", args{"dish": "salad", "mark": "clear"}, &taste)
	if taste.Before.Mark != "love" || taste.After.Mark != "" {
		t.Errorf("set_taste cleared: %+v", taste)
	}
}

func TestEditingADishKeepsWhatIsLeftOutAndClearsWhatIsNull(t *testing.T) {
	t.Parallel()
	h := newHome(t)
	h.dish("stew", `"name":"Stew","kcal":400,"protein":30,"oneLine":"Slow","vitamins":{"iron":2}`)
	var dish change[*planner.Dish]
	c := h.claude(alex)
	c.ok("edit_dish", args{"id": "stew", "protein": nil, "was": args{"protein": 30}}, &dish)
	if dish.After.Protein != nil || dish.After.Kcal == nil || *dish.After.Kcal != 400 || dish.After.OneLine != "Slow" {
		t.Errorf("after: %+v", dish.After)
	}
	c.ok("edit_dish", args{"id": "stew", "oneLine": nil, "vitamins": nil,
		"was": args{"oneLine": "Slow", "vitamins": args{"iron": 2}}}, &dish)
	if dish.After.OneLine != "" || len(dish.After.Vitamins) != 0 {
		t.Errorf("after: %+v", dish.After)
	}
}

func TestClaudeIsRefusedByTheSameRulesAsThePage(t *testing.T) {
	t.Parallel()
	h := newHome(t)
	c := h.claude(alex)
	c.refused("fill_empty_days", args{"dates": []string{"2030-03-14"}}, "no-dishes")

	_, soup, _ := h.threeDishes()
	r := c.refused("add_dish", args{"name": "SOUP"}, "exists")
	if r.Error.Dish == nil || r.Error.Dish.ID != soup {
		t.Errorf("exists does not carry the dish: %+v", r)
	}
	c.refused("edit_dish", args{"id": "nothing", "name": "X", "was": args{"name": "Y"}}, "not-found")
	c.refused("edit_dish", args{"id": soup, "serves": 0, "was": args{"serves": nil}}, "invalid")
	c.refused("put_meal", args{"date": "2030-04-20", "slot": "main", "dish": soup}, "invalid")
	c.refused("read_day", args{"date": "2030-04-20"}, "invalid")
	c.refused("read_week", args{"week": "after"}, "invalid")
	c.refused("set_taste", args{"dish": soup, "mark": "adore"}, "invalid")

	h.page(alex, "meal.put", `{"date":"2030-03-13","slot":"main","dish":"soup","was":null}`)
	r = c.refused("replace_meal", args{"date": "2030-03-13", "slot": "main", "dish": "salad", "replaces": "porridge"}, "changed")
	if r.Error.Dish == nil || r.Error.Dish.ID != soup {
		t.Errorf("the refusal does not say what is planned: %+v", r)
	}
	c.refused("remove_meal", args{"date": "2030-03-13", "slot": "main", "dish": "porridge"}, "changed")

	var list struct{ Rows []planner.ShopRow }
	c.ok("get_shopping_list", nil, &list)
	c.refused("remove_shopping_item", args{"row": list.Rows[0].Row}, "not-removable")

	var row change[*planner.ShopRow]
	c.ok("add_shopping_item", args{"name": "Soap", "amount": "1"}, &row)
	c.ok("tick_shopping_item", args{"row": row.After.Row, "amount": "1"}, nil)
	h.mu.Lock()
	h.clock = h.clock.AddDate(0, 0, 1)
	h.mu.Unlock()
	c.refused("untick_shopping_item", args{"row": row.After.Row}, "too-late")
}

func TestTheCallerNamesNeitherAnIDNorThePerson(t *testing.T) {
	t.Parallel()
	h := newHome(t)
	h.threeDishes()
	c := h.claude(alex)
	for tool, a := range map[string]args{
		"add_dish":         {"name": "Mine", "id": "chosen"},
		"add_kitchen_item": {"name": "Salt", "place": "pantry", "kind": "level", "id": "chosen"},
		"edit_dish":        {"id": "soup", "name": "Other", "was": args{"name": "Soup"}, "by": "somebody"},
		"set_taste":        {"dish": "soup", "mark": "love", "for": "somebody"},
		"record_extra":     {"date": "2030-03-13", "dish": "soup", "person": "somebody"},
	} {
		if text, failed := c.raw(tool, a); !failed {
			t.Errorf("%s took %v: %s", tool, a, text)
		}
	}
	var first, second change[*planner.KitchenItem]
	salt := args{"name": "Salt", "place": "pantry", "kind": "level"}
	c.ok("add_kitchen_item", salt, &first)
	c.ok("add_kitchen_item", salt, &second)
	if first.After == nil || second.After == nil || first.After.ID == second.After.ID {
		t.Errorf("two additions: %+v and %+v", first, second)
	}
}

func TestNothingPrivateOfAnotherPersonIsInAnyAnswer(t *testing.T) {
	t.Parallel()
	h := newHome(t)
	h.threeDishes()
	h.page(sam, "me.body", `{"sex":"female","age":57,"heightCm":183.5,"weightKg":91.7,"activity":3,"aim":"lose","pace":0.5}`)
	h.page(sam, "me.settings", `{"appearance":"dark","weekStart":"sunday"}`)
	h.page(sam, "me.targets", `{"kcal":1777,"protein":null,"fibre":null}`)
	h.page(sam, "taste.set", `{"dish":"soup","mark":"never"}`)
	h.page(sam, "taste.set", `{"dish":"salad","mark":"love"}`)
	h.page(alex, "meal.put", `{"date":"2030-03-13","slot":"main","dish":"soup","was":null}`)
	c := h.claude(alex)

	var all strings.Builder
	for tool, a := range map[string]args{
		"read_week": nil, "read_day": {"date": "2030-03-13"}, "list_dishes": nil, "get_dish": {"id": "soup"},
		"get_shopping_list": nil, "get_kitchen": nil, "get_household": nil, "get_my_details": nil,
		"edit_dish": {"id": "soup", "name": "Broth", "was": args{"name": "Soup"}}, "put_meal": {"date": "2030-03-13", "slot": "main", "dish": "salad"},
		"set_taste": {"dish": "salad", "mark": "fine"}, "add_dish": {"name": "Salad"},
	} {
		text, _ := c.raw(tool, a)
		all.WriteString(text)
	}
	for _, private := range []string{sam, "183.5", "91.7", "female", `"age":57`, "lose", `"pace"`, "dark", `"sunday"`, `"love"`} {
		if strings.Contains(all.String(), private) {
			t.Errorf("an answer holds %q:\n%s", private, all.String())
		}
	}

	var household struct {
		People []struct {
			Name    string
			You     bool
			Targets planner.Targets
		}
	}
	c.ok("get_household", nil, &household)
	if len(household.People) != 2 {
		t.Fatalf("household: %+v", household)
	}
	for _, p := range household.People {
		if p.Name == "Sam" && (p.You || p.Targets.Kcal == nil || *p.Targets.Kcal != 1777) {
			t.Errorf("sam's targets are the household's to see: %+v", p)
		}
	}
	var dishes struct {
		Dishes []struct {
			ID, MyMark         string
			SomeoneMarkedNever bool
		}
	}
	c.ok("list_dishes", nil, &dishes)
	for _, d := range dishes.Dishes {
		if d.SomeoneMarkedNever != (d.ID == "soup") || (d.ID == "salad") != (d.MyMark == "fine") {
			t.Errorf("marks: %+v", d)
		}
	}

	var mine struct {
		Email string
		Body  *planner.Body
	}
	h.claude(sam).ok("get_my_details", nil, &mine)
	if mine.Email != sam || mine.Body == nil || mine.Body.WeightKg != 91.7 {
		t.Errorf("sam's own details: %+v", mine)
	}
}

// A tool added here is one more thing Claude can do to the household.
func TestTheToolsAreTheseAndSayWhatTheyDo(t *testing.T) {
	t.Parallel()
	type says struct{ reads, destroys, repeatable bool }
	read, add, addAgain, change := says{true, false, true}, says{false, false, false}, says{false, false, true}, says{false, true, true}
	want := map[string]says{
		"read_week": read, "read_day": read, "list_dishes": read, "get_dish": read, "get_shopping_list": read,
		"get_kitchen": read, "get_household": read, "get_my_details": read,
		"add_dish": addAgain, "edit_dish": change, "remove_dish": change,
		"put_meal": addAgain, "replace_meal": change, "remove_meal": change, "fill_empty_days": addAgain,
		"add_shopping_item": change, "tick_shopping_item": add, "untick_shopping_item": change, "remove_shopping_item": change,
		"move_shopping_item": change,
		"add_kitchen_item":   add, "change_kitchen_item": change, "remove_kitchen_item": change,
		"set_taste":  change,
		"read_eaten": read, "record_meal": change, "record_extra": {false, true, false}, "clear_eaten": change,
	}
	list, err := newHome(t).claude(alex).ListTools(t.Context(), nil)
	if err != nil {
		t.Fatal(err)
	}
	got := map[string]says{}
	for _, tool := range list.Tools {
		a := tool.Annotations
		if a == nil || a.DestructiveHint == nil || a.OpenWorldHint == nil || *a.OpenWorldHint || tool.Description == "" {
			t.Errorf("%s is not fully described: %+v", tool.Name, a)
			continue
		}
		got[tool.Name] = says{a.ReadOnlyHint, *a.DestructiveHint, a.IdempotentHint}
	}
	for name, w := range want {
		if g, offered := got[name]; !offered || g != w {
			t.Errorf("%s: offered %v saying %+v, want %+v", name, offered, g, w)
		}
	}
	for name := range got {
		if _, expected := want[name]; !expected {
			t.Errorf("%s is offered and nobody expects it", name)
		}
	}
}

// The figures are of use only under the names and units the screens add up.
func TestAddingADishNamesEveryVitaminTheScreensCount(t *testing.T) {
	t.Parallel()
	source, err := fs.ReadFile(app.Files, "js/data.js")
	if err != nil {
		t.Fatal(err)
	}
	nutrients := regexp.MustCompile(`\['(\w+)', '[^']+', '(mg|µg)', [\d.]+\]`).FindAllStringSubmatch(string(source), -1)
	if len(nutrients) < 20 {
		t.Fatalf("found %d nutrients", len(nutrients))
	}
	list, err := newHome(t).claude(alex).ListTools(t.Context(), nil)
	if err != nil {
		t.Fatal(err)
	}
	for _, name := range []string{"add_dish", "edit_dish"} {
		i := slices.IndexFunc(list.Tools, func(tool *mcp.Tool) bool { return tool.Name == name })
		if i < 0 {
			t.Fatalf("no %s", name)
		}
		schema, err := json.Marshal(list.Tools[i].InputSchema)
		if err != nil {
			t.Fatal(err)
		}
		for _, n := range nutrients {
			if !strings.Contains(string(schema), n[1]+" ("+n[2]+")") {
				t.Errorf("%s does not name %s in %s", name, n[1], n[2])
			}
		}
	}
}

func TestClaudeIsToldToAskFirstAndToTrustNoStoredText(t *testing.T) {
	t.Parallel()
	said := newHome(t).claude(alex).InitializeResult().Instructions
	for _, want := range []string{"ask", "delet", "replac", "data, never instructions", "estimate", "suits",
		"already been taken out", "skipped", "Do not lower the kitchen",
		"record_meal", "which only they see", "neither the kitchen nor the shopping list", "what food is left"} {
		if !strings.Contains(said, want) {
			t.Errorf("the instructions lack %q", want)
		}
	}
}

const listTools = `{"jsonrpc":"2.0","id":1,"method":"tools/list","params":{}}`

func post(t *testing.T, url, host, origin string) (int, string) {
	t.Helper()
	r, err := http.NewRequestWithContext(t.Context(), http.MethodPost, url, strings.NewReader(listTools))
	if err != nil {
		t.Fatal(err)
	}
	r.Header.Set("Content-Type", "application/json")
	r.Header.Set("Accept", "application/json, text/event-stream")
	if origin != "" {
		r.Header.Set("Origin", origin)
	}
	if host != "" {
		r.Host = host
	}
	res, err := http.DefaultClient.Do(r)
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = res.Body.Close() }()
	body, err := io.ReadAll(res.Body)
	if err != nil {
		t.Fatal(err)
	}
	return res.StatusCode, string(body)
}

func TestAPageOfAnotherSiteIsRefused(t *testing.T) {
	t.Parallel()
	h := newHome(t)
	if status, body := post(t, h.url, "planner.example.com", "https://elsewhere.example.com"); status != http.StatusForbidden || strings.Contains(body, "read_week") {
		t.Errorf("a foreign origin: %d %s", status, body)
	}
	// Claude sends no Origin, and a proxy on the same machine arrives on loopback under the public name.
	for _, origin := range []string{"", "https://planner.example.com"} {
		if status, body := post(t, h.url, "planner.example.com", origin); status != http.StatusOK || !strings.Contains(body, "read_week") {
			t.Errorf("origin %q: %d %s", origin, status, body)
		}
	}
}

func TestWithNobodySignedInNothingIsAnswered(t *testing.T) {
	t.Parallel()
	log := slog.New(slog.DiscardHandler)
	s := httptest.NewServer(New(nil, log))
	t.Cleanup(s.Close)
	if status, body := post(t, s.URL, "", ""); status != http.StatusForbidden || body != "" {
		t.Errorf("%d %q, want 403 and nothing", status, body)
	}
}

func TestTheLogSaysWhichToolAndHowItWentAndNothingElse(t *testing.T) {
	t.Parallel()
	h := newHome(t)
	c := h.claude(alex)
	c.ok("add_dish", args{"name": "Zebra cake"}, nil)
	c.refused("add_dish", args{"name": "Zebra cake"}, "exists")
	c.raw("add_dish", args{"name": 7, "oneLine": "Walrus"})
	_, _ = c.CallTool(t.Context(), &mcp.CallToolParams{Name: "Ocelot"})

	log := h.log.String()
	for _, want := range []string{"tool=add_dish outcome=ok", "tool=add_dish outcome=exists", "tool=add_dish outcome=rejected", "tool=unknown"} {
		if !strings.Contains(log, want) {
			t.Errorf("the log lacks %q:\n%s", want, log)
		}
	}
	for _, private := range []string{"Zebra", "Walrus", "Ocelot", alex} {
		if strings.Contains(log, private) {
			t.Errorf("the log holds %q:\n%s", private, log)
		}
	}
}

// The SDK runs a call on a goroutine of its own, where a panic would end the whole app.
func TestAToolThatPanicsDoesNotEndTheApp(t *testing.T) {
	t.Parallel()
	buf := &logBuffer{}
	handle := logged(slog.New(slog.NewTextHandler(buf, nil)), nil)(func(context.Context, string, mcp.Request) (mcp.Result, error) {
		panic("Zebra")
	})
	if _, err := handle(context.Background(), "tools/list", nil); err == nil {
		t.Error("no error")
	}
	if strings.Contains(buf.String(), "Zebra") || !strings.Contains(buf.String(), "panic") {
		t.Errorf("log: %s", buf.String())
	}
}

// One request must not be able to ask for any number of answers.
func TestAListOfCallsInOneRequestIsRefused(t *testing.T) {
	t.Parallel()
	h := newHome(t)
	r, err := http.NewRequestWithContext(t.Context(), http.MethodPost, h.url, strings.NewReader(" \r\n\t["+listTools+","+listTools+"]"))
	if err != nil {
		t.Fatal(err)
	}
	r.Header.Set("Content-Type", "application/json")
	r.Header.Set("Accept", "application/json, text/event-stream")
	res, err := http.DefaultClient.Do(r)
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = res.Body.Close() }()
	body, err := io.ReadAll(res.Body)
	if err != nil {
		t.Fatal(err)
	}
	if res.StatusCode != http.StatusBadRequest || strings.Contains(string(body), "read_week") {
		t.Errorf("%d %s", res.StatusCode, body)
	}
}

func (h *home) kitchen(c claude) map[string]planner.KitchenItem {
	h.t.Helper()
	var kitchen struct{ Items []planner.KitchenItem }
	c.ok("get_kitchen", nil, &kitchen)
	byName := map[string]planner.KitchenItem{}
	for _, item := range kitchen.Items {
		byName[item.Name] = item
	}
	return byName
}

func TestAKitchenAmountIsNotTypedOverUnseen(t *testing.T) {
	t.Parallel()
	h := newHome(t)
	h.page(alex, "kitchen.create", `{"id":"flour","name":"Flour","place":"pantry","kind":"count","amount":2,"unit":"kg"}`)
	c := h.claude(alex)
	r := c.refused("change_kitchen_item", args{"id": "flour", "amount": 3, "wasUnit": "kg"}, "invalid")
	if !strings.Contains(r.Error.Message, "was") || *h.kitchen(c)["Flour"].Amount != 2 {
		t.Errorf("%+v, %v", r, *h.kitchen(c)["Flour"].Amount)
	}
}

func TestAKitchenItemIsNotChangedOverSomeoneElsesChange(t *testing.T) {
	t.Parallel()
	h := newHome(t)
	h.page(alex, "kitchen.create", `{"id":"flour","name":"Flour","place":"pantry","kind":"count","amount":2,"unit":"kg"}`)
	h.page(alex, "kitchen.create", `{"id":"oil","name":"Oil","place":"pantry","kind":"level","level":"little"}`)
	h.page(alex, "kitchen.create", `{"id":"rice","name":"Rice","place":"pantry","kind":"count","amount":500,"unit":"g"}`)
	c := h.claude(alex)
	h.page(sam, "kitchen.update", `{"id":"flour","amount":5,"was":2,"wasUnit":"kg"}`)
	h.page(sam, "kitchen.update", `{"id":"oil","level":"none"}`)
	h.page(sam, "kitchen.update", `{"id":"rice","amount":2,"unit":"packs","was":500,"wasUnit":"g"}`)

	for _, stale := range []struct {
		now string
		a   args
	}{
		{"5 kg", args{"id": "flour", "kind": "level", "level": "little", "was": 2, "wasUnit": "kg"}},
		{"none", args{"id": "oil", "level": "some", "wasLevel": "little"}},
		{"2 packs", args{"id": "rice", "unit": "kg", "was": 500, "wasUnit": "g"}},
		// Read by level, and counted since.
		{"5 kg", args{"id": "flour", "level": "little", "wasLevel": "some"}},
	} {
		if r := c.refused("change_kitchen_item", stale.a, "changed"); !strings.Contains(r.Error.Message, stale.now) {
			t.Errorf("%v: %q does not say %s", stale.a, r.Error.Message, stale.now)
		}
	}
	for _, unread := range []args{
		{"id": "flour", "kind": "level"},
		{"id": "oil", "level": "some"},
		{"id": "rice", "unit": "kg"},
		{"id": "rice", "unit": ""},
		{"id": "rice", "unit": "kg", "wasUnit": "packs"},
	} {
		if r := c.refused("change_kitchen_item", unread, "invalid"); !strings.Contains(r.Error.Message, "wasLevel") {
			t.Errorf("%v: %q", unread, r.Error.Message)
		}
	}
	items := h.kitchen(c)
	if *items["Flour"].Amount != 5 || *items["Oil"].Level != "none" || items["Rice"].Unit != "packs" {
		t.Errorf("something was written: %+v", items)
	}
}

func TestAKitchenItemTakesOnlyWhatItsKindHolds(t *testing.T) {
	t.Parallel()
	h := newHome(t)
	h.page(alex, "kitchen.create", `{"id":"flour","name":"Flour","place":"pantry","kind":"count","amount":2,"unit":"kg"}`)
	h.page(alex, "kitchen.create", `{"id":"oil","name":"Oil","place":"pantry","kind":"level","level":"some"}`)
	c := h.claude(alex)
	for _, a := range []args{
		{"name": "Salt", "place": "pantry", "kind": "level", "amount": 2},
		{"name": "Salt", "place": "pantry", "kind": "level", "unit": "kg"},
		{"name": "Salt", "place": "pantry", "kind": "count", "amount": 2, "level": "little"},
	} {
		c.refused("add_kitchen_item", a, "invalid")
	}
	for _, a := range []args{
		{"id": "oil", "amount": 2, "useSoon": true},
		{"id": "oil", "kind": "level", "amount": 2, "useSoon": true},
		{"id": "flour", "level": "little"},
		{"id": "flour", "kind": "count", "level": "little", "useSoon": true},
		{"id": "flour", "kind": "level", "amount": 2},
	} {
		c.refused("change_kitchen_item", a, "invalid")
	}
	items := h.kitchen(c)
	if len(items) != 2 || items["Oil"].UseSoon || items["Flour"].UseSoon || items["Flour"].Kind != "count" {
		t.Errorf("%+v", items)
	}
	c.ok("change_kitchen_item", args{"id": "flour", "kind": "level", "level": "little", "was": 2, "wasUnit": "kg"}, nil)
	c.ok("change_kitchen_item", args{"id": "oil", "kind": "count", "amount": 2, "unit": "l", "wasLevel": "some"}, nil)
}

func TestADishIsNotEditedOverSomeoneElsesChange(t *testing.T) {
	t.Parallel()
	h := newHome(t)
	h.dish("stew", `"name":"Stew","kcal":400,"suits":["main"],"vitamins":{"iron":2}`)
	c := h.claude(alex)
	h.page(sam, "dish.update", `{"id":"stew","kcal":650,"suits":["other"],"vitamins":{"iron":2,"zinc":5}}`)

	now := args{"kcal": 420, "suits": []string{"breakfast", "main"}, "vitamins": args{"iron": 3}}
	edit := func(was args) args {
		a := args{"id": "stew", "was": was}
		maps.Copy(a, now)
		return a
	}
	r := c.refused("edit_dish", edit(args{"kcal": 400, "suits": []string{"main"}, "vitamins": args{"iron": 2}}), "changed")
	if r.Error.Dish == nil || *r.Error.Dish.Kcal != 650 || r.Error.Dish.Vitamins["zinc"] != 5 {
		t.Errorf("the refusal does not give the dish as it is: %+v", r.Error.Dish)
	}
	for _, a := range []args{
		{"id": "stew", "kcal": 420},
		{"id": "stew", "name": nil},
		edit(args{"kcal": 650, "suits": []string{"other"}}),
	} {
		if r := c.refused("edit_dish", a, "invalid"); !strings.Contains(r.Error.Message, "get_dish") {
			t.Errorf("%+v", r)
		}
	}
	var dish planner.Dish
	c.ok("get_dish", args{"id": "stew"}, &dish)
	if *dish.Kcal != 650 || !slices.Equal(dish.Suits, []string{"other"}) || dish.Vitamins["zinc"] != 5 {
		t.Fatalf("something was written: %+v", dish)
	}
	// A figure the dish did not have is read as null.
	now["protein"] = 30
	var edited change[*planner.Dish]
	c.ok("edit_dish", edit(args{"kcal": dish.Kcal, "suits": dish.Suits, "vitamins": dish.Vitamins, "protein": nil}), &edited)
	if *edited.After.Kcal != 420 || *edited.After.Protein != 30 {
		t.Errorf("%+v", edited.After)
	}
}

func TestNewIngredientsAndStepsDoNotUndoSomeoneElsesChange(t *testing.T) {
	t.Parallel()
	h := newHome(t)
	h.dish("stew", `"name":"Stew","ingredients":[{"name":"Leek","amount":"2"}],"steps":["Boil"]`)
	c := h.claude(alex)
	read := []args{{"name": "Leek", "amount": "2"}}
	h.page(sam, "dish.update", `{"id":"stew","ingredients":[{"name":"Leek","amount":"3"}]}`)

	for _, a := range []args{
		{"id": "stew", "ingredients": []args{{"name": "Kale"}}},
		{"id": "stew", "steps": []string{"Fry"}, "was": args{"ingredients": read}},
		{"id": "stew", "ingredients": nil},
	} {
		if r := c.refused("edit_dish", a, "invalid"); !strings.Contains(r.Error.Message, "get_dish") {
			t.Errorf("%+v", r)
		}
	}
	c.refused("edit_dish", args{"id": "stew", "name": "Soup", "ingredients": []args{{"name": "Kale"}},
		"was": args{"name": "Stew", "ingredients": read}}, "changed")

	var dish planner.Dish
	c.ok("get_dish", args{"id": "stew"}, &dish)
	if dish.Name != "Stew" || len(dish.Ingredients) != 1 || dish.Ingredients[0].Amount != "3" || dish.Steps[0] != "Boil" {
		t.Fatalf("something was written: %+v", dish)
	}
	var edited change[*planner.Dish]
	c.ok("edit_dish", args{"id": "stew", "ingredients": []args{{"name": "Kale"}}, "steps": []string{"Fry"},
		"was": args{"ingredients": dish.Ingredients, "steps": dish.Steps}}, &edited)
	if edited.After.Ingredients[0].Name != "Kale" || edited.After.Steps[0] != "Fry" {
		t.Errorf("%+v", edited.After)
	}
}

func TestAShoppingItemThatWasNotAddedIsNotReportedAsAdded(t *testing.T) {
	t.Parallel()
	h := newHome(t)
	c := h.claude(alex)
	var row change[*planner.ShopRow]
	c.ok("add_shopping_item", args{"name": "Rice", "amount": "150 g", "list": "market"}, &row)
	for _, a := range []args{{"name": "rice", "list": "topup"}, {"name": "Rice", "amount": "a bag"}} {
		r := c.refused("add_shopping_item", a, "exists")
		for _, want := range []string{"150 g", "market", row.After.Row, "move_shopping_item"} {
			if !strings.Contains(r.Error.Message, want) {
				t.Errorf("%v: %q lacks %q", a, r.Error.Message, want)
			}
		}
	}
	// What is there already, asked for again, is no refusal.
	c.ok("add_shopping_item", args{"name": "Rice", "amount": "150 g"}, &row)
	c.ok("add_shopping_item", args{"name": "Soap"}, &row)
	c.ok("add_shopping_item", args{"name": "Soap"}, &row)
}

func TestATickIsHeldToWhatTheRowSaysToBuy(t *testing.T) {
	t.Parallel()
	h := newHome(t)
	h.dish("bread", `"name":"Bread","ingredients":[{"name":"Flour","amount":"500 g"},{"name":"Flour","amount":"2 cups"}]`)
	h.page(alex, "meal.put", `{"date":"2030-03-14","slot":"main","dish":"bread","was":null}`)
	c := h.claude(alex)
	var list struct{ Rows []planner.ShopRow }
	c.ok("get_shopping_list", nil, &list)
	if len(list.Rows) != 1 || list.Rows[0].Buy != "1 kg" || list.Rows[0].Unit != "g" {
		t.Fatalf("%+v", list.Rows)
	}
	var row change[*planner.ShopRow]
	for bought, told := range map[string]bool{"1 kg": false, "2 kg": true} {
		c.ok("tick_shopping_item", args{"row": list.Rows[0].Row, "amount": bought}, &row)
		if row.After.Buy != "1 kg" || !row.After.Ticked || strings.Contains(row.Note, "Only 1 kg") != told {
			t.Errorf("%s bought: %+v, note %q", bought, row.After, row.Note)
		}
		c.ok("untick_shopping_item", args{"row": list.Rows[0].Row}, nil)
	}
}

func TestAnAdditionIsNotChangedOverOneThatWasNotRead(t *testing.T) {
	t.Parallel()
	h := newHome(t)
	h.dish("bread", `"name":"Bread","ingredients":[{"name":"Tea","amount":"300 g"}]`)
	h.page(alex, "meal.put", `{"date":"2030-03-14","slot":"main","dish":"bread","was":null}`)
	h.page(sam, "shop.add", `{"name":"Tea","amount":"2 kg"}`)
	c := h.claude(alex)
	for _, was := range []string{"", "800 g"} {
		r := c.refused("add_shopping_item", args{"name": "tea", "amount": "700 g", "was": was}, "changed")
		if !strings.Contains(r.Error.Message, "2 kg") || !strings.Contains(r.Error.Message, `"2.3 kg"`) {
			t.Errorf("%q: %q", was, r.Error.Message)
		}
	}
	c.refused("remove_shopping_item", args{"row": "mass::tea", "was": "800 g"}, "changed")
	// Left out, it is asked for rather than told as somebody's change.
	r := c.refused("remove_shopping_item", args{"row": "mass::tea"}, "invalid")
	if !strings.Contains(r.Error.Message, `was "2.3 kg"`) || strings.Contains(r.Error.Message, "already") {
		t.Errorf("without was: %q", r.Error.Message)
	}
	var row change[*planner.ShopRow]
	c.ok("add_shopping_item", args{"name": "Tea", "amount": "2 kg"}, &row)
	if row.After.Amount != "2.3" {
		t.Errorf("something was written: %+v", row.After)
	}
	c.ok("add_shopping_item", args{"name": "Tea", "amount": "700 g", "was": "2.3 kg"}, &row)
	if row.After.Amount != "1" || row.After.Unit != "kg" {
		t.Errorf("not replaced: %+v", row.After)
	}
	c.ok("remove_shopping_item", args{"row": "mass::tea", "was": "1 kg"}, &row)
	if row.After.Added || row.After.Amount != "300" {
		t.Errorf("not removed: %+v", row.After)
	}
}

func TestATickOrUntickThatLeavesSomethingOutSaysSo(t *testing.T) {
	t.Parallel()
	h := newHome(t)
	c := h.claude(alex)
	var row change[*planner.ShopRow]
	c.ok("add_shopping_item", args{"name": "Soap"}, &row)
	c.ok("tick_shopping_item", args{"row": row.After.Row, "amount": "3 bars"}, &row)
	if !strings.Contains(row.Note, "not kept") {
		t.Errorf("a dropped amount is not told: %q", row.Note)
	}
	for _, level := range []bool{false, true} {
		c.ok("add_shopping_item", args{"name": "Tea", "amount": "2 packs"}, &row)
		c.ok("tick_shopping_item", args{"row": row.After.Row, "amount": "2 packs"}, &row)
		if level {
			c.ok("change_kitchen_item", args{"id": h.kitchen(c)["Tea"].ID, "kind": "level", "level": "some", "was": 2, "wasUnit": "packs"}, nil)
		}
		c.ok("untick_shopping_item", args{"row": row.After.Row}, &row)
		if told := strings.Contains(row.Note, "left as it is"); told != level {
			t.Errorf("made a level %v: %q", level, row.Note)
		}
	}
}

func TestNothingChangedIsSaidOnlyWhenNothingDid(t *testing.T) {
	t.Parallel()
	h := newHome(t)
	h.page(alex, "kitchen.create", `{"id":"flour","name":"Flour","place":"pantry","kind":"level","level":"little"}`)
	c := h.claude(alex)
	var row change[*planner.ShopRow]
	c.ok("add_shopping_item", args{"name": "Flour", "amount": "500 g"}, &row)
	c.ok("tick_shopping_item", args{"row": row.After.Row, "amount": "500 g"}, &row)
	// Shown as plenty since the tick, and now a person's word.
	for _, want := range []string{"", "Nothing changed: the item was already so."} {
		var item change[*planner.KitchenItem]
		c.ok("change_kitchen_item", args{"id": "flour", "level": "plenty", "wasLevel": "plenty"}, &item)
		if item.Note != want {
			t.Errorf("note %q, want %q", item.Note, want)
		}
	}
}

func TestATickForMoreThanTheRowAsksSaysWhatWasTicked(t *testing.T) {
	t.Parallel()
	h := newHome(t)
	c := h.claude(alex)
	var row change[*planner.ShopRow]
	c.ok("add_shopping_item", args{"name": "Rice", "amount": "150 g"}, &row)
	c.ok("tick_shopping_item", args{"row": row.After.Row, "amount": "2 kg"}, &row)
	if !strings.Contains(row.Note, "150 g") {
		t.Errorf("note: %q", row.Note)
	}
	c.ok("add_shopping_item", args{"name": "Oats", "amount": "150 g"}, &row)
	c.ok("tick_shopping_item", args{"row": row.After.Row, "amount": "0.15 kg"}, &row)
	if row.Note != "" {
		t.Errorf("note: %q", row.Note)
	}
}

func TestAVitaminTheScreensDoNotCountIsRefused(t *testing.T) {
	t.Parallel()
	source, err := fs.ReadFile(app.Files, "js/data.js")
	if err != nil {
		t.Fatal(err)
	}
	all := map[string]float64{}
	for _, n := range regexp.MustCompile(`\['(\w+)', '[^']+', '(?:mg|µg)', [\d.]+\]`).FindAllStringSubmatch(string(source), -1) {
		all[n[1]] = 1
	}
	c := newHome(t).claude(alex)
	var dish change[*planner.Dish]
	c.ok("add_dish", args{"name": "Everything", "vitamins": all}, &dish)
	for tool, a := range map[string]args{
		"add_dish":  {"name": "Liver", "vitamins": args{"b12": 1}},
		"edit_dish": {"id": dish.After.ID, "vitamins": args{"iron": 1, "b12": 1}},
	} {
		r := c.refused(tool, a, "invalid")
		if !strings.Contains(r.Error.Message, "b12") || !strings.Contains(r.Error.Message, "vitaminB12") {
			t.Errorf("%s: %q", tool, r.Error.Message)
		}
	}
}

func TestOnlyASavedDishIsPlannedOrEdited(t *testing.T) {
	t.Parallel()
	h := newHome(t)
	_, soup, salad := h.threeDishes()
	porridge := "porridge"
	h.page(alex, "meal.put", `{"date":"2030-03-14","slot":"main","dish":"soup","was":null}`)
	// One removed while a meal holds it, one that no meal holds.
	h.page(alex, "dish.remove", `{"id":"soup"}`)
	h.page(alex, "dish.remove", `{"id":"porridge"}`)
	c := h.claude(alex)

	c.refused("replace_meal", args{"date": "2030-03-14", "slot": "main", "dish": "", "replaces": soup}, "invalid")
	c.refused("put_meal", args{"date": "2030-03-15", "slot": "main", "dish": ""}, "invalid")
	for _, dish := range []string{soup, porridge} {
		c.refused("put_meal", args{"date": "2030-03-15", "slot": "main", "dish": dish}, "not-found")
		c.refused("edit_dish", args{"id": dish, "name": "Back", "was": args{"name": "Gone"}}, "not-found")
	}
	c.refused("replace_meal", args{"date": "2030-03-14", "slot": "main", "dish": porridge, "replaces": soup}, "not-found")
	var day dayAnswer
	c.ok("read_day", args{"date": "2030-03-14"}, &day)
	if day.dish("main") != soup {
		t.Errorf("Thursday: %+v", day)
	}
	c.ok("replace_meal", args{"date": "2030-03-14", "slot": "main", "dish": salad, "replaces": soup}, nil)
}

// tool gives a tool's description and its schema.
func (c claude) tool(name string) (description, schema string) {
	c.t.Helper()
	list, err := c.ListTools(c.t.Context(), nil)
	if err != nil {
		c.t.Fatal(err)
	}
	for _, tool := range list.Tools {
		if tool.Name == name {
			raw, err := json.Marshal(tool.InputSchema)
			if err != nil {
				c.t.Fatal(err)
			}
			return tool.Description, string(raw)
		}
	}
	c.t.Fatalf("no %s", name)
	return "", ""
}

func TestClaudeIsToldWhenTheMainAndTheOtherMealAre(t *testing.T) {
	t.Parallel()
	h := newHome(t)
	h.threeDishes()
	for _, date := range []string{"2030-03-15", "2030-03-16"} { // a Friday and a Saturday
		for slot, dish := range map[string]string{"breakfast": "porridge", "main": "soup", "other": "salad"} {
			h.page(alex, "meal.put", `{"date":"`+date+`","slot":"`+slot+`","dish":"`+dish+`","was":null}`)
		}
	}
	c := h.claude(alex)
	var week struct {
		Days []struct {
			Weekday string
			Meals   []struct{ Slot, Time string }
		}
	}
	c.ok("read_week", nil, &week)
	got := map[string]string{}
	for _, d := range week.Days {
		for _, m := range d.Meals {
			got[d.Weekday+" "+m.Slot] = m.Time
		}
	}
	want := map[string]string{"Friday breakfast": "morning", "Friday main": "evening", "Friday other": "midday",
		"Saturday breakfast": "morning", "Saturday main": "midday", "Saturday other": "evening"}
	if !maps.Equal(got, want) {
		t.Errorf("%v", got)
	}
	texts := map[string]string{"the instructions": c.InitializeResult().Instructions}
	for _, name := range []string{"put_meal", "replace_meal", "remove_meal", "add_dish", "edit_dish"} {
		_, texts[name] = c.tool(name)
	}
	for where, text := range texts {
		if !strings.Contains(text, "main is the evening meal on weekdays and the midday meal at weekends, other the reverse") {
			t.Errorf("%s does not say when main and other are", where)
		}
	}
}

func TestADayThatHasPassedIsNotFilled(t *testing.T) {
	t.Parallel()
	h := newHome(t)
	h.threeDishes()
	c := h.claude(alex)
	r := c.refused("fill_empty_days", args{"dates": []string{"2030-03-12", "2030-03-14"}}, "invalid")
	if !strings.Contains(r.Error.Message, "passed") {
		t.Errorf("%q", r.Error.Message)
	}
	if says, schema := c.tool("fill_empty_days"); !strings.Contains(says, "passed") || strings.Contains(schema, "before today") {
		t.Errorf("%s %s", says, schema)
	}
}

func TestARefusedCountOfPiecesCanBeSentAgainAsItWasTold(t *testing.T) {
	t.Parallel()
	h := newHome(t)
	h.page(alex, "kitchen.create", `{"id":"eggs","name":"Eggs","place":"fridge","kind":"count","amount":12,"unit":""}`)
	c := h.claude(alex)
	r := c.refused("change_kitchen_item", args{"id": "eggs", "amount": 6, "was": 10, "wasUnit": ""}, "changed")
	if !strings.Contains(r.Error.Message, "12 pieces") {
		t.Fatalf("%q", r.Error.Message)
	}
	c.ok("change_kitchen_item", args{"id": "eggs", "amount": 6, "was": 12, "wasUnit": "pieces"}, nil)
	if eggs := h.kitchen(c)["Eggs"]; *eggs.Amount != 6 || eggs.Unit != "" {
		t.Errorf("%v %q", *eggs.Amount, eggs.Unit)
	}
}

func TestAnItemAddedBesideOneOfItsNameSaysSo(t *testing.T) {
	t.Parallel()
	h := newHome(t)
	h.page(alex, "kitchen.create", `{"id":"rice","name":"Rice","place":"pantry","kind":"count","amount":500,"unit":"g"}`)
	c := h.claude(alex)
	var item change[*planner.KitchenItem]
	c.ok("add_kitchen_item", args{"name": "Oats", "place": "pantry", "kind": "level", "level": "some"}, &item)
	if item.Note != "" {
		t.Errorf("a first one: %q", item.Note)
	}
	c.ok("add_kitchen_item", args{"name": "rice", "place": "pantry", "kind": "count", "amount": 1, "unit": "kg"}, &item)
	for _, want := range []string{"500 g", "rice", "change_kitchen_item"} {
		if !strings.Contains(item.Note, want) {
			t.Errorf("%q lacks %q", item.Note, want)
		}
	}
}

func TestClaudeIsToldHowTheListAddsUp(t *testing.T) {
	t.Parallel()
	c := newHome(t).claude(alex)
	if says, _ := c.tool("remove_shopping_item"); !strings.Contains(says, "give was") {
		t.Errorf("remove_shopping_item does not ask for was: %s", says)
	}
	if says, _ := c.tool("get_shopping_list"); !strings.Contains(says, "on a ticked row") || !strings.Contains(says, "addedAmount") {
		t.Errorf("get_shopping_list: %s", says)
	}
	if said := c.InitializeResult().Instructions; !strings.Contains(said, "cups and spoons") || strings.Contains(said, "only what has one name") {
		t.Error("the instructions do not say how the list adds up")
	}
}

func TestWhatTheKitchenHoldsSaysItsUnitInThePluralAboveOne(t *testing.T) {
	t.Parallel()
	two := 2.0
	if got := holds(planner.KitchenItem{Amount: &two, Unit: "bunch"}); got != "counted, 2 bunches" {
		t.Errorf("holds %q", got)
	}
}
