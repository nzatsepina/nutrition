package web

import (
	"bufio"
	"bytes"
	"io"
	"log/slog"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/nzatsepina/nutrition/app"
	"github.com/nzatsepina/nutrition/internal/access"
)

func signedProof(t *testing.T, email string, part access.Part) string {
	t.Helper()
	proof, err := signIn.Proof(email, part)
	if err != nil {
		t.Fatal(err)
	}
	return proof
}

func appWith(h Handlers) http.Handler {
	return New(app.Files, access.New(team, audiences), slog.New(slog.DiscardHandler), h)
}

// whoami answers with the signed-in address.
var whoami = http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) { _, _ = io.WriteString(w, Email(r.Context())) })

func TestAProofOpensOnlyThePartItWasMadeFor(t *testing.T) {
	t.Parallel()
	app := appWith(Handlers{API: whoami, MCP: whoami})
	site, mcp := signedProof(t, "Alex@Example.com", access.Site), signedProof(t, "Alex@Example.com", access.MCP)
	for _, c := range []struct{ path, proof, other string }{
		{"/api/state", site, mcp},
		{"/mcp", mcp, site},
	} {
		if w := ask(app, http.MethodPost, c.path, c.proof); w.Code != http.StatusOK || w.Body.String() != "alex@example.com" {
			t.Errorf("%s with its own proof: %d, %q", c.path, w.Code, w.Body)
		}
		for _, proof := range []string{"", c.other} {
			if w := ask(app, http.MethodPost, c.path, proof); w.Code != http.StatusForbidden || w.Body.Len() != 0 {
				t.Errorf("%s with a proof that is not its own: %d, %q", c.path, w.Code, w.Body)
			}
		}
	}
	if w := ask(app, http.MethodGet, "/", mcp); w.Code != http.StatusForbidden {
		t.Errorf("the page with Claude's proof: %d", w.Code)
	}
}

func TestAPartWithNoHandlerAnswersNothing(t *testing.T) {
	t.Parallel()
	app := appWith(Handlers{})
	site, mcp := signedProof(t, "alex@example.com", access.Site), signedProof(t, "alex@example.com", access.MCP)
	for _, method := range []string{http.MethodGet, http.MethodPost} {
		if w := ask(app, method, "/api/state", site); w.Code != http.StatusNotFound {
			t.Errorf("%s /api/state: %d, want 404", method, w.Code)
		}
		if w := ask(app, method, "/mcp", mcp); w.Code != http.StatusForbidden || w.Body.Len() != 0 {
			t.Errorf("%s /mcp: %d, %q", method, w.Code, w.Body)
		}
	}
}

func TestMCPRefusesEveryoneUntilItIsSetUp(t *testing.T) {
	t.Parallel()
	siteOnly := map[access.Part]string{access.Site: audiences[access.Site]}
	app := New(app.Files, access.New(team, siteOnly), slog.New(slog.DiscardHandler), Handlers{MCP: whoami})
	for _, part := range []access.Part{access.Site, access.MCP} {
		if w := ask(app, http.MethodPost, "/mcp", signedProof(t, "alex@example.com", part)); w.Code != http.StatusForbidden || w.Body.Len() != 0 {
			t.Errorf("%s proof: %d, %q", part, w.Code, w.Body)
		}
	}
}

func TestAnotherSiteCannotWriteToTheAPI(t *testing.T) {
	t.Parallel()
	app := appWith(Handlers{API: whoami, MCP: whoami})
	for _, c := range []struct {
		path, header, value string
		part                access.Part
		want                int
	}{
		{"/api/commands", "Sec-Fetch-Site", "cross-site", access.Site, http.StatusForbidden},
		{"/api/commands", "Origin", "https://elsewhere.example", access.Site, http.StatusForbidden},
		{"/api/commands", "Sec-Fetch-Site", "same-origin", access.Site, http.StatusOK},
		{"/mcp", "Origin", "https://elsewhere.example", access.MCP, http.StatusOK},
	} {
		r := httptest.NewRequest(http.MethodPost, c.path, nil)
		r.Header.Set(access.Header, signedProof(t, "alex@example.com", c.part))
		r.Header.Set(c.header, c.value)
		w := httptest.NewRecorder()
		app.ServeHTTP(w, r)
		if w.Code != c.want || (c.want == http.StatusForbidden && w.Body.Len() != 0) {
			t.Errorf("%s with %s %s: %d %q, want %d and no word of why", c.path, c.header, c.value, w.Code, w.Body, c.want)
		}
	}
}

func TestARequestBodyHasALimit(t *testing.T) {
	t.Parallel()
	read := http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if _, err := io.Copy(io.Discard, r.Body); err != nil {
			w.WriteHeader(http.StatusRequestEntityTooLarge)
		}
	})
	app := appWith(Handlers{API: read, MCP: read})
	for _, c := range []struct {
		path  string
		part  access.Part
		limit int
	}{
		{"/api/commands", access.Site, 1 << 20},
		{"/api/picture", access.Site, 5 << 19},
		{"/mcp", access.MCP, 1 << 20},
	} {
		proof := signedProof(t, "alex@example.com", c.part)
		for size, want := range map[int]int{c.limit: http.StatusOK, c.limit + 1: http.StatusRequestEntityTooLarge} {
			r := httptest.NewRequest(http.MethodPost, c.path, bytes.NewReader(make([]byte, size)))
			r.Header.Set(access.Header, proof)
			w := httptest.NewRecorder()
			app.ServeHTTP(w, r)
			if w.Code != want {
				t.Errorf("%s with %d bytes: %d, want %d", c.path, size, w.Code, want)
			}
		}
	}
}

func TestTheLogHoldsTheRouteAndNoIdFromThePath(t *testing.T) {
	t.Parallel()
	api := http.NewServeMux()
	api.Handle("GET /api/picture/{id}", whoami)
	var log bytes.Buffer
	app := New(app.Files, access.New(team, audiences), slog.New(slog.NewTextHandler(&log, nil)), Handlers{API: api, MCP: whoami})
	site := signedProof(t, "alex@example.com", access.Site)
	for _, proof := range []string{site, ""} {
		ask(app, http.MethodGet, "/api/picture/private-id?q=private-words", proof)
		ask(app, http.MethodGet, "/api/nothing/private-id", proof)
		ask(app, http.MethodGet, "/mcp?q=private-words", proof)
	}
	for _, private := range []string{"private-", "alex@"} {
		if strings.Contains(log.String(), private) {
			t.Errorf("the log holds %q:\n%s", private, log.String())
		}
	}
	for _, route := range []string{`route="GET /api/picture/{id}"`, "route=/api/ ", "route=/mcp "} {
		if !strings.Contains(log.String(), route) {
			t.Errorf("the log has no %q:\n%s", route, log.String())
		}
	}
}

func TestOneAnswerCanStreamPastTheWriteTimeout(t *testing.T) {
	t.Parallel()
	const timeout = 500 * time.Millisecond
	read, failed := make(chan struct{}), make(chan error, 1)
	stream := http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		rc := http.NewResponseController(w)
		if err := rc.SetWriteDeadline(time.Time{}); err != nil {
			failed <- err
			return
		}
		_, _ = io.WriteString(w, "first\n")
		if err := rc.Flush(); err != nil {
			failed <- err
			return
		}
		<-read
		time.Sleep(timeout + timeout/5) // only real time passes a connection's deadline
		_, _ = io.WriteString(w, "second\n")
	})
	log := slog.New(slog.DiscardHandler)
	server := httptest.NewUnstartedServer(nil)
	server.Config = NewServer(signIn.Front(appWith(Handlers{API: stream}), "alex@example.com"), log)
	server.Config.ReadTimeout, server.Config.WriteTimeout = timeout, timeout
	server.Start()
	t.Cleanup(server.Close)

	client := server.Client()
	client.Timeout = 5 * time.Second
	resp, err := client.Get(server.URL + "/api/events")
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = resp.Body.Close() })
	body := bufio.NewReader(resp.Body)
	first, err := body.ReadString('\n') // arrives while the handler still waits
	close(read)
	if first != "first\n" {
		select {
		case cause := <-failed:
			t.Fatal(cause)
		default:
			t.Fatalf("got %q, %v", first, err)
		}
	}
	if second, err := body.ReadString('\n'); second != "second\n" {
		t.Errorf("after the timeout: %q, %v", second, err)
	}
}
