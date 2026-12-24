package api

import (
	"bufio"
	"bytes"
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"io"
	"log/slog"
	"net/http"
	"net/http/httptest"
	"os"
	"strings"
	"sync"
	"testing"
	"time"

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
	http.DefaultTransport = signIn
	os.Exit(m.Run())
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

type site struct {
	*httptest.Server
	db  *sql.DB
	log *logBuffer
}

// newSite is the whole site, signing in whoever a request names. tune changes it before it starts.
func newSite(t *testing.T, tune ...func(*API, *http.Server)) *site {
	t.Helper()
	db, err := store.Open(context.Background(), t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = db.Close() })
	logs := &logBuffer{}
	log := slog.New(slog.NewTextHandler(logs, nil))
	noon := time.Date(2030, 3, 13, 12, 0, 0, 0, time.UTC)
	a := New(planner.New(db, func() time.Time { return noon }), log)
	h := web.New(app.Files, access.New(team, audiences), log, web.Handlers{API: a})
	s := httptest.NewUnstartedServer(signIn.Front(h, alex))
	for _, f := range tune {
		f(a, s.Config)
	}
	s.Start()
	t.Cleanup(s.Close)
	t.Cleanup(a.EndStreams) // runs first: Close waits for the streams to end
	return &site{Server: s, db: db, log: logs}
}

func (s *site) request(t *testing.T, email, method, path, contentType, body string) *http.Request {
	t.Helper()
	// The deadline makes a stream that says nothing fail rather than hang.
	ctx, cancel := context.WithTimeout(context.Background(), 20*time.Second)
	t.Cleanup(cancel)
	r, err := http.NewRequestWithContext(ctx, method, s.URL+path, strings.NewReader(body))
	if err != nil {
		t.Fatal(err)
	}
	r.Header.Set(devaccess.EmailHeader, email)
	r.Header.Set("Nutrition-Time-Zone", "Asia/Tokyo")
	if contentType != "" {
		r.Header.Set("Content-Type", contentType)
	}
	return r
}

func (s *site) ask(t *testing.T, email, method, path, contentType, body string) (int, http.Header, []byte) {
	t.Helper()
	res, err := s.Client().Do(s.request(t, email, method, path, contentType, body))
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = res.Body.Close() }()
	got, err := io.ReadAll(res.Body)
	if err != nil {
		t.Fatal(err)
	}
	return res.StatusCode, res.Header, got
}

func (s *site) state(t *testing.T, email string) (snapshot planner.Snapshot) {
	t.Helper()
	status, header, body := s.ask(t, email, "GET", "/api/state", "", "")
	if status != http.StatusOK || header.Get("Cache-Control") != "no-store" {
		t.Fatalf("state: %d, cached %q", status, header.Get("Cache-Control"))
	}
	if err := json.Unmarshal(body, &snapshot); err != nil {
		t.Fatal(err)
	}
	return snapshot
}

// command sends a change made for the person who is signed in as it goes.
func (s *site) command(t *testing.T, email, id, typ, args string) (int, answer) {
	t.Helper()
	return s.commandFor(t, s.state(t, email).Me.ID, email, id, typ, args)
}

func (s *site) commandFor(t *testing.T, person, email, id, typ, args string) (int, answer) {
	t.Helper()
	status, _, body := s.ask(t, email, "POST", "/api/commands", "application/json",
		`{"id":"`+id+`","type":"`+typ+`","for":"`+person+`","args":`+args+`}`)
	var got answer
	if err := json.Unmarshal(body, &got); err != nil {
		t.Fatalf("%s: %d %q", typ, status, body)
	}
	return status, got
}

// upload sends a picture made for this person, or for nobody in particular.
func (s *site) upload(t *testing.T, person, email, picture string) (int, []byte) {
	t.Helper()
	r := s.request(t, email, "POST", "/api/picture", "image/png", picture)
	if person != "" {
		r.Header.Set("For-Person", person)
	}
	res, err := s.Client().Do(r)
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = res.Body.Close() }()
	body, err := io.ReadAll(res.Body)
	if err != nil {
		t.Fatal(err)
	}
	return res.StatusCode, body
}

type stream struct {
	*http.Response
	lines *bufio.Reader
}

func (s *site) events(t *testing.T, email string) stream {
	t.Helper()
	res, err := s.Client().Do(s.request(t, email, "GET", "/api/events", "", ""))
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = res.Body.Close() })
	if res.StatusCode != http.StatusOK {
		t.Fatalf("events: %d", res.StatusCode)
	}
	return stream{res, bufio.NewReader(res.Body)}
}

func (s stream) line(t *testing.T) string {
	t.Helper()
	for {
		line, err := s.lines.ReadString('\n')
		if err != nil {
			t.Fatal(err)
		}
		if line != "\n" {
			return strings.TrimSuffix(line, "\n")
		}
	}
}

type event struct {
	Epoch    string `json:"epoch"`
	Revision int64  `json:"revision"`
}

// event is the next change told, past any heartbeats.
func (s stream) event(t *testing.T) (told event) {
	t.Helper()
	line := s.line(t)
	for line == "event: beat" {
		if data := s.line(t); data != "data: {}" {
			t.Fatalf("a beat carried %q", data)
		}
		line = s.line(t)
	}
	data, found := strings.CutPrefix(line, "data: ")
	if err := json.Unmarshal([]byte(data), &told); !found || err != nil {
		t.Fatalf("the stream said %q", line)
	}
	return told
}

func TestEachPersonIsSentTheirOwnSnapshotInTheirBrowsersTimeZone(t *testing.T) {
	t.Parallel()
	s := newSite(t)
	first, second := s.state(t, alex), s.state(t, sam)
	if first.Me.Email != alex || second.Me.Email != sam || first.Me.ID == second.Me.ID {
		t.Errorf("%q and %q", first.Me.Email, second.Me.Email)
	}
	if first.Me.TimeZone != "Asia/Tokyo" {
		t.Errorf("time zone %q", first.Me.TimeZone)
	}
}

func TestAChangeByOnePersonIsToldToAnothersOpenStream(t *testing.T) {
	t.Parallel()
	s := newSite(t)
	s.state(t, alex)
	s.state(t, sam)
	open := s.events(t, alex)
	if open.Header.Get("Content-Type") != "text/event-stream" || open.Header.Get("Cache-Control") != "no-store" ||
		open.Header.Get("X-Accel-Buffering") != "no" {
		t.Errorf("headers %v", open.Header)
	}
	began, state := open.event(t), s.state(t, alex)
	if began != (event{state.Epoch, state.Revision}) || state.Epoch == "" {
		t.Fatalf("began with %+v at %q %d", began, state.Epoch, state.Revision)
	}
	status, got := s.command(t, sam, "one", "me.settings", `{"appearance":"dark","weekStart":"sunday"}`)
	if status != http.StatusOK || got.Snapshot.Me.Settings.Appearance != "dark" {
		t.Fatalf("%d %+v", status, got.Snapshot.Me.Settings)
	}
	told := open.event(t)
	if told != (event{began.Epoch, got.Snapshot.Revision}) || told.Revision <= began.Revision {
		t.Errorf("told %+v after %+v, the change made %d", told, began, got.Snapshot.Revision)
	}
}

func TestACommandSentAgainChangesNothing(t *testing.T) {
	t.Parallel()
	s := newSite(t)
	s.command(t, alex, "one", "me.settings", `{"appearance":"dark","weekStart":"monday"}`)
	s.command(t, alex, "two", "me.settings", `{"appearance":"light","weekStart":"monday"}`)
	status, got := s.command(t, alex, "one", "me.settings", `{"appearance":"dark","weekStart":"monday"}`)
	if status != http.StatusOK || got.Snapshot.Me.Settings.Appearance != "light" {
		t.Errorf("%d %+v", status, got.Snapshot.Me.Settings)
	}
}

func TestARefusedCommandCarriesTheCodeAndTheSnapshot(t *testing.T) {
	t.Parallel()
	s := newSite(t)
	admin := s.state(t, alex)
	s.state(t, sam)
	status, got := s.command(t, sam, "one", "member.role", `{"person":"`+admin.Me.ID+`","role":"member"}`)
	if status != http.StatusConflict || got.Code != planner.NotAllowed || got.Snapshot.Me.Email != sam {
		t.Errorf("%d %q for %q", status, got.Code, got.Snapshot.Me.Email)
	}
}

func TestACommandMadeForAnotherPersonChangesNothingAndStaysSendable(t *testing.T) {
	t.Parallel()
	s := newSite(t)
	owner, other := s.state(t, alex).Me.ID, s.state(t, sam).Me.ID
	const dark = `{"appearance":"dark","weekStart":"monday"}`
	status, got := s.commandFor(t, owner, sam, "one", "me.settings", dark)
	if status != http.StatusConflict || got.Code != planner.OtherPerson || got.Snapshot.Me.ID != other ||
		got.Snapshot.Me.Settings.Appearance == "dark" {
		t.Errorf("%d %q for %q, %+v", status, got.Code, got.Snapshot.Me.ID, got.Snapshot.Me.Settings)
	}
	status, got = s.commandFor(t, owner, alex, "one", "me.settings", dark)
	if status != http.StatusOK || got.Snapshot.Me.Settings.Appearance != "dark" {
		t.Errorf("its owner afterwards: %d %+v", status, got.Snapshot.Me.Settings)
	}
	// A command already done is no more the other person's to ask about.
	if status, got = s.commandFor(t, owner, sam, "one", "me.settings", dark); got.Code != planner.OtherPerson {
		t.Errorf("sent again by another: %d %q", status, got.Code)
	}
}

func TestAPictureMustSayWhoseItIs(t *testing.T) {
	t.Parallel()
	s := newSite(t)
	owner := s.state(t, alex).Me.ID
	s.state(t, sam)
	const picture = "\x89PNG\r\n\x1a\n made up"
	if status, body := s.upload(t, "", sam, picture); status != http.StatusBadRequest {
		t.Errorf("for nobody: %d %s", status, body)
	}
	status, body := s.upload(t, owner, sam, picture)
	if status != http.StatusConflict || !bytes.Contains(body, []byte(`"code":"other_person"`)) {
		t.Errorf("for another: %d %s", status, body)
	}
	for _, p := range s.state(t, sam).People {
		if p.Picture != nil {
			t.Errorf("%s has a picture", p.Name)
		}
	}
}

func TestCommandsOfEatenReachTheirOwnPersonOnly(t *testing.T) {
	t.Parallel()
	s := newSite(t)
	today := s.state(t, alex).Today
	cake := `{"id":"x-cake","date":"` + today + `","slot":null,"mark":"c1","state":"eaten","dish":null,` +
		`"name":"Lemon cake","portion":1,"food":{"kcal":600},"planned":null,"was":null}`
	if status, got := s.command(t, alex, "1", "eaten.put", cake); status != http.StatusOK || len(got.Snapshot.Eaten) != 1 {
		t.Fatalf("put: %d %+v", status, got)
	}

	sam1 := s.state(t, sam).Me.ID
	stale := strings.Replace(cake, `"was":null`, `"was":"c1"`, 1)
	stale = strings.Replace(stale, "Lemon cake", "Plum", 1)
	for name, c := range map[string]struct{ method, path, body string }{
		"state":   {"GET", "/api/state", ""},
		"refused": {"POST", "/api/commands", `{"id":"2","type":"eaten.put","for":"` + sam1 + `","args":` + stale + `}`},
		"gone": {"POST", "/api/commands", `{"id":"3","type":"eaten.remove","for":"` + sam1 +
			`","args":{"id":"x-cake","date":"` + today + `","was":"c1"}}`},
	} {
		_, _, body := s.ask(t, sam, c.method, c.path, "application/json", c.body)
		if !bytes.Contains(body, []byte(`"eaten":[]`)) || bytes.Contains(body, []byte("Lemon cake")) {
			t.Errorf("%s: %s", name, body)
		}
	}
	if got := s.state(t, alex).Eaten; len(got) != 1 {
		t.Errorf("alex has %+v", got)
	}
}

func TestACommandThePageMayNotSendIsMalformed(t *testing.T) {
	t.Parallel()
	s := newSite(t)
	for name, c := range map[string]struct{ contentType, body string }{
		"a form's type":        {"text/plain", `{"id":"1","type":"shop.add","for":"p","args":{}}`},
		"not JSON":             {"application/json", `{`},
		"two of them":          {"application/json", `{"id":"1","type":"shop.add","for":"p"}{}`},
		"no id":                {"application/json", `{"type":"shop.add","for":"p","args":{}}`},
		"no person":            {"application/json", `{"id":"1","type":"shop.add","args":{}}`},
		"unknown type":         {"application/json", `{"id":"1","type":"dish.estimated","for":"p","args":{}}`},
		"Claude's new dish":    {"application/json", `{"id":"2","type":"claude.dish.create","for":"p","args":{"name":"Stew"}}`},
		"Claude's dish change": {"application/json", `{"id":"3","type":"claude.dish.update","for":"p","args":{"id":"x"}}`},
		"Claude's record":      {"application/json", `{"id":"4","type":"claude.eaten.put","for":"p","args":{}}`},
	} {
		status, _, body := s.ask(t, alex, "POST", "/api/commands", c.contentType, c.body)
		if status != http.StatusBadRequest || string(body) != `{"code":"invalid"}` {
			t.Errorf("%s: %d %s", name, status, body)
		}
	}
}

func TestABodyOverTheLimitIsTooLarge(t *testing.T) {
	t.Parallel()
	s := newSite(t)
	for path, size := range map[string]int{"/api/commands": 1<<20 + 1, "/api/picture": 5<<19 + 1} {
		status, _, _ := s.ask(t, alex, "POST", path, "application/json", strings.Repeat(" ", size))
		if status != http.StatusRequestEntityTooLarge {
			t.Errorf("%s: %d", path, status)
		}
	}
}

func TestAPictureIsKeptAndServedOnlyToBeCachedPrivately(t *testing.T) {
	t.Parallel()
	s := newSite(t)
	const picture = "\x89PNG\r\n\x1a\n made up"
	if status, body := s.upload(t, s.state(t, alex).Me.ID, alex, picture); status != http.StatusOK {
		t.Fatalf("%d %s", status, body)
	}
	address := s.state(t, sam).People[0].Picture
	if address == nil {
		t.Fatal("the picture is not in the snapshot")
	}
	status, header, body := s.ask(t, sam, "GET", *address, "", "")
	if string(body) != picture || header.Get("Content-Type") != "image/png" ||
		!strings.HasPrefix(header.Get("Cache-Control"), "private") {
		t.Errorf("%d %q %v", status, body, header)
	}
	status, body = s.upload(t, s.state(t, alex).Me.ID, alex, "<svg/>")
	if status != http.StatusConflict || !bytes.Contains(body, []byte(`"code":"invalid"`)) {
		t.Errorf("a refused picture: %d %s", status, body)
	}
	status, _, body = s.ask(t, alex, "GET", "/api/picture/none", "", "")
	if status != http.StatusNotFound || string(body) != `{"code":"not-found"}` {
		t.Errorf("no such picture: %d %s", status, body)
	}
}

func TestAFailureSaysNothingAndLogsNobody(t *testing.T) {
	t.Parallel()
	s := newSite(t)
	s.state(t, alex)
	if err := s.db.Close(); err != nil {
		t.Fatal(err)
	}
	for _, c := range [][2]string{{"GET", "/api/state"}, {"GET", "/api/events"}, {"POST", "/api/commands"}} {
		status, _, body := s.ask(t, alex, c[0], c[1], "application/json", `{"id":"secret-id","type":"shop.add","for":"p","args":{"name":"leeks"}}`)
		if status != http.StatusInternalServerError || len(body) != 0 {
			t.Errorf("%s: %d %q", c[1], status, body)
		}
	}
	s.Close()
	logged := s.log.String()
	for _, private := range []string{alex, "secret-id", "leeks"} {
		if strings.Contains(logged, private) {
			t.Errorf("the log holds %q:\n%s", private, logged)
		}
	}
	if !strings.Contains(logged, `msg=request method=GET route="GET /api/state"`) {
		t.Errorf("the log has no route:\n%s", logged)
	}
}

func TestAStreamBeatsAndOutlivesTheServersWriteLimit(t *testing.T) {
	t.Parallel()
	const limit = 200 * time.Millisecond
	s := newSite(t, func(a *API, server *http.Server) {
		a.beat, server.WriteTimeout = 20*time.Millisecond, limit
	})
	began := time.Now()
	open := s.events(t, alex)
	open.event(t)
	for time.Since(began) < 2*limit {
		if name, data := open.line(t), open.line(t); name != "event: beat" || data != "data: {}" {
			t.Fatalf("the stream said %q, %q", name, data)
		}
	}
}

func TestAStreamJoinsThePersonAndReadsNoSnapshot(t *testing.T) {
	t.Parallel()
	s := newSite(t)
	// Every snapshot reads the supplements, so none can be built without them.
	if _, err := s.db.Exec("DROP TABLE supplement"); err != nil {
		t.Fatal(err)
	}
	told := s.events(t, alex).event(t)
	var people, revision int64
	err := s.db.QueryRow("SELECT (SELECT count(*) FROM person), revision FROM household").Scan(&people, &revision)
	if err != nil || people != 1 || told.Revision != revision || told.Epoch == "" {
		t.Errorf("told %+v at revision %d with %d people: %v", told, revision, people, err)
	}
}

func TestShuttingDownEndsAnOpenStream(t *testing.T) {
	t.Parallel()
	var server *http.Server
	s := newSite(t, func(a *API, srv *http.Server) {
		server = srv
		srv.RegisterOnShutdown(a.EndStreams)
	})
	open := s.events(t, alex)
	open.event(t)
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	if err := server.Shutdown(ctx); err != nil {
		t.Fatal(err)
	}
	if _, err := io.ReadAll(open.lines); err != nil && !errors.Is(err, io.EOF) {
		t.Errorf("the stream was cut: %v", err)
	}
}
