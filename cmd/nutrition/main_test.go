package main

import (
	"bufio"
	"context"
	"encoding/json"
	"io"
	"log/slog"
	"net"
	"net/http"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/nzatsepina/nutrition/internal/access"
	"github.com/nzatsepina/nutrition/internal/config"
	"github.com/nzatsepina/nutrition/internal/devaccess"
)

const team = "example.cloudflareaccess.com"

var (
	audiences = map[access.Part]string{access.Site: strings.Repeat("a", 64), access.MCP: strings.Repeat("c", 64)}
	signIn    *devaccess.Access
)

// The app fetches the sign-in's keys through the default transport, which the tests use as well
// to reach the app itself.
type transport struct{ others http.RoundTripper }

func (t transport) RoundTrip(r *http.Request) (*http.Response, error) {
	if r.URL.Host == team {
		return signIn.RoundTrip(r)
	}
	return t.others.RoundTrip(r)
}

func TestMain(m *testing.M) {
	var err error
	if signIn, err = devaccess.New(team, audiences); err != nil {
		panic(err)
	}
	http.DefaultTransport = transport{http.DefaultTransport}
	os.Exit(m.Run())
}

type running struct {
	site, well string
	stop       func() error
}

func listen(t *testing.T) net.Listener {
	t.Helper()
	l, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	return l
}

func start(t *testing.T, data string, parts map[access.Part]string) running {
	t.Helper()
	ctx, cancel := context.WithCancel(context.Background())
	site, well := listen(t), listen(t)
	c := config.Config{Team: team, Audiences: parts}
	ended := make(chan error, 1)
	go func() { ended <- serve(ctx, c, data, site, well, slog.New(slog.DiscardHandler)) }()
	var stopped bool
	stop := func() error {
		if stopped {
			return nil
		}
		stopped = true
		cancel()
		select {
		case err := <-ended:
			return err
		// Well under the time a stop may take, so that a stream left open shows.
		case <-time.After(5 * time.Second):
			t.Fatal("did not stop")
			return nil
		}
	}
	t.Cleanup(func() { _ = stop() })
	return running{"http://" + site.Addr().String(), "http://" + well.Addr().String() + "/health", stop}
}

// ask signs alex in to the part and gives the answer's status and body.
func (a running) ask(t *testing.T, method, path string, part access.Part, body string) (int, []byte) {
	t.Helper()
	resp := a.open(t, method, path, part, body)
	defer func() { _ = resp.Body.Close() }()
	got, err := io.ReadAll(resp.Body)
	if err != nil {
		t.Fatal(err)
	}
	return resp.StatusCode, got
}

func (a running) open(t *testing.T, method, path string, part access.Part, body string) *http.Response {
	t.Helper()
	req, err := http.NewRequestWithContext(t.Context(), method, a.site+path, strings.NewReader(body))
	if err != nil {
		t.Fatal(err)
	}
	proof, err := signIn.Proof("alex@example.com", part)
	if err != nil {
		t.Fatal(err)
	}
	req.Header.Set(access.Header, proof)
	if body != "" {
		req.Header.Set("Content-Type", "application/json")
		req.Header.Set("Accept", "application/json, text/event-stream")
	}
	resp, err := http.DefaultClient.Do(req)
	if err != nil {
		t.Fatal(err)
	}
	return resp
}

type state struct {
	Me      struct{ ID string }
	People  []struct{}
	Dishes  []struct{ Name string }
	Kitchen []struct{ Name string }
}

func (a running) state(t *testing.T) state {
	t.Helper()
	status, body := a.ask(t, http.MethodGet, "/api/state", access.Site, "")
	var s state
	if err := json.Unmarshal(body, &s); status != http.StatusOK || err != nil {
		t.Fatalf("state: %d, %v", status, err)
	}
	return s
}

func TestANewHouseholdStartsEmptyAndKeepsWhatIsSavedOverARestart(t *testing.T) {
	t.Parallel()
	data := t.TempDir()
	app := start(t, data, audiences)
	if err := health(t.Context(), app.well); err != nil {
		t.Errorf("not well: %v", err)
	}
	s := app.state(t)
	if len(s.People) != 1 || len(s.Dishes) != 0 || len(s.Kitchen) != 0 {
		t.Errorf("a new household holds %+v", s)
	}
	status, body := app.ask(t, http.MethodPost, "/api/commands", access.Site,
		`{"id":"one","type":"dish.create","for":"`+s.Me.ID+`","args":{"name":"Lentil soup"}}`)
	if status != http.StatusOK {
		t.Fatalf("saving: %d %s", status, body)
	}
	backup := filepath.Join(data, "backups", "nutrition-"+time.Now().UTC().Format("2006-01-02")+".db")
	for tries := 0; ; tries++ {
		if _, err := os.Stat(backup); err == nil {
			break
		} else if tries == 200 {
			t.Fatalf("no backup: %v", err)
		}
		time.Sleep(10 * time.Millisecond)
	}
	if err := app.stop(); err != nil {
		t.Fatalf("stopped with %v", err)
	}
	if health(t.Context(), app.well) == nil {
		t.Error("still well after it stopped")
	}

	s = start(t, data, audiences).state(t)
	if len(s.Dishes) != 1 || s.Dishes[0].Name != "Lentil soup" {
		t.Errorf("after a restart the dishes are %+v", s.Dishes)
	}
}

func TestAStopEndsOpenStreams(t *testing.T) {
	t.Parallel()
	app := start(t, t.TempDir(), audiences)
	resp := app.open(t, http.MethodGet, "/api/events", access.Site, "")
	defer func() { _ = resp.Body.Close() }()
	if resp.StatusCode != http.StatusOK {
		t.Fatalf("no stream: %d", resp.StatusCode)
	}
	if _, err := bufio.NewReader(resp.Body).ReadString('\n'); err != nil {
		t.Fatal(err)
	}
	if err := app.stop(); err != nil {
		t.Errorf("stopped with %v", err)
	}
}

const hello = `{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"2025-06-18","capabilities":{},"clientInfo":{"name":"test","version":"1"}}}` //nolint:misspell // the protocol's own spelling

func TestClaudeSavesWhatThePageThenShows(t *testing.T) {
	t.Parallel()
	app := start(t, t.TempDir(), audiences)
	if status, body := app.ask(t, http.MethodPost, "/mcp", access.MCP, hello); status != http.StatusOK {
		t.Fatalf("hello: %d %s", status, body)
	}
	status, body := app.ask(t, http.MethodPost, "/mcp", access.MCP,
		`{"jsonrpc":"2.0","id":2,"method":"tools/call","params":{"name":"add_dish","arguments":{"name":"Lentil soup"}}}`)
	if status != http.StatusOK || strings.Contains(string(body), `"isError":true`) {
		t.Fatalf("adding a dish: %d %s", status, body)
	}
	if s := app.state(t); len(s.Dishes) != 1 || s.Dishes[0].Name != "Lentil soup" {
		t.Errorf("the page sees %+v", s.Dishes)
	}
	// A stream held open here would hold up the stop.
	if status, _ := app.ask(t, http.MethodGet, "/mcp", access.MCP, ""); status != http.StatusMethodNotAllowed {
		t.Errorf("a GET got %d", status)
	}
	if err := app.stop(); err != nil {
		t.Errorf("stopped with %v", err)
	}
}

func TestClaudeIsRefusedTheSitesProofAndWhereNoAudienceIsSet(t *testing.T) {
	t.Parallel()
	with := start(t, t.TempDir(), audiences)
	without := start(t, t.TempDir(), map[access.Part]string{access.Site: audiences[access.Site]})
	for name, c := range map[string]struct {
		app  running
		part access.Part
	}{"the site's proof": {with, access.Site}, "no audience": {without, access.MCP}} {
		if status, body := c.app.ask(t, http.MethodPost, "/mcp", c.part, hello); status != http.StatusForbidden || len(body) != 0 {
			t.Errorf("%s: %d %s", name, status, body)
		}
	}
	without.state(t) // the site goes on working
}

func TestADataFolderThatCannotBeUsedStopsTheStart(t *testing.T) {
	t.Parallel()
	data := filepath.Join(t.TempDir(), "file")
	if err := os.WriteFile(data, nil, 0o600); err != nil {
		t.Fatal(err)
	}
	site, well := listen(t), listen(t)
	ctx, cancel := context.WithTimeout(t.Context(), 5*time.Second)
	defer cancel()
	err := serve(ctx, config.Config{Team: team, Audiences: audiences}, data, site, well, slog.New(slog.DiscardHandler))
	if err == nil || !strings.Contains(err.Error(), "data folder") {
		t.Errorf("started with %v", err)
	}
}

func TestAnUnknownCommandIsRefused(t *testing.T) {
	t.Parallel()
	if err := run(t.Context(), []string{"serve"}, slog.New(slog.DiscardHandler)); err == nil {
		t.Error("taken")
	}
}

// A browser may name a zone as it was once called, which the small image's own zone files leave out.
func TestAZoneIsTakenByItsOldNameAndItsNew(t *testing.T) {
	t.Parallel()
	app := start(t, t.TempDir(), audiences)
	me := app.state(t).Me.ID
	for id, zone := range map[string]string{"old": "Europe/Kiev", "new": "Europe/Kyiv"} {
		status, body := app.ask(t, http.MethodPost, "/api/commands", access.Site,
			`{"id":"`+id+`","type":"me.profile","for":"`+me+`","args":{"timeZone":"`+zone+`"}}`)
		if status != http.StatusOK {
			t.Errorf("%s: %d %s", zone, status, body)
		}
	}
}
