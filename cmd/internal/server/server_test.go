package server

import (
	"context"
	"log/slog"
	"net"
	"net/http"
	"os"
	"strings"
	"testing"
	"testing/synctest"
	"time"

	"github.com/nzatsepina/nutrition/internal/access"
	"github.com/nzatsepina/nutrition/internal/devaccess"
	"github.com/nzatsepina/nutrition/internal/planner"
	"github.com/nzatsepina/nutrition/internal/store"
)

const team = "example.cloudflareaccess.com"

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

// A stop waits for the requests being answered, so none may be one that never ends.
func TestAStopDoesNotWaitOnAClientThatListens(t *testing.T) {
	t.Parallel()
	l, err := (&net.ListenConfig{}).Listen(t.Context(), "tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	ctx, stop := context.WithCancel(t.Context())
	defer stop()
	ran := make(chan error, 1)
	go func() {
		ran <- Run(ctx, Options{
			Data: t.TempDir(), Check: access.New(team, audiences), Site: l, Log: slog.New(slog.DiscardHandler),
			Front: func(h http.Handler) http.Handler { return signIn.Front(h, "alex@example.com") },
		})
	}()

	r, err := http.NewRequestWithContext(t.Context(), http.MethodPost, "http://"+l.Addr().String()+"/mcp", strings.NewReader(
		`{"jsonrpc":"2.0","id":1,"method":"subscriptions/listen","params":{"notifications":{"toolsListChanged":true},`+
			`"_meta":{"io.modelcontextprotocol/protocolVersion":"2026-07-28",`+
			`"io.modelcontextprotocol/clientInfo":{"name":"test","version":"1"},"io.modelcontextprotocol/clientCapabilities":{}}}}`))
	if err != nil {
		t.Fatal(err)
	}
	r.Header.Set("Content-Type", "application/json")
	r.Header.Set("Accept", "application/json, text/event-stream")
	r.Header.Set("Mcp-Protocol-Version", "2026-07-28")
	r.Header.Set("Mcp-Method", "subscriptions/listen")
	// Returns once the answer has begun, with the request still open if it is one that lasts.
	res, err := http.DefaultClient.Do(r)
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = res.Body.Close() }()

	stop()
	if err := <-ran; err != nil {
		t.Errorf("the stop: %v", err)
	}
}

func TestOpenScreensHearOfTheNewDayAtTheHouseholdsMidnight(t *testing.T) {
	t.Parallel()
	synctest.Test(t, func(t *testing.T) {
		db, err := store.Open(t.Context(), t.TempDir())
		if err != nil {
			t.Fatal(err)
		}
		defer func() { _ = db.Close() }()
		p := planner.New(db, time.Now)
		// The clock here starts at midnight UTC, which is half past ten in Adelaide.
		if _, err := p.Snapshot(planner.WithTimeZone(t.Context(), "Australia/Adelaide"), "alex@example.com"); err != nil {
			t.Fatal(err)
		}
		told, stop := p.Subscribe()
		defer stop()
		time.Sleep(30 * time.Second) // the app need not start on the minute

		ctx, cancel := context.WithCancel(t.Context())
		ended := make(chan struct{})
		go func() {
			defer close(ended)
			keepSettled(ctx, p.Settle, slog.New(slog.DiscardHandler))
		}()
		defer func() { cancel(); <-ended }()

		midnight := time.Date(2000, 1, 1, 13, 30, 0, 0, time.UTC)
		time.Sleep(time.Until(midnight) - time.Second)
		synctest.Wait()
		if len(told) != 0 {
			t.Fatal("told of a new day before it began")
		}
		time.Sleep(2 * time.Second)
		synctest.Wait()
		if len(told) != 1 {
			t.Error("not told of the new day")
		}
	})
}
