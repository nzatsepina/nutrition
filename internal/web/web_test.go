package web

import (
	"bytes"
	"log/slog"
	"net/http"
	"net/http/httptest"
	"os"
	"strings"
	"testing"

	"github.com/nzatsepina/nutrition/app"
	"github.com/nzatsepina/nutrition/internal/access"
	"github.com/nzatsepina/nutrition/internal/devaccess"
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
	http.DefaultTransport = signIn
	os.Exit(m.Run())
}

func ask(app http.Handler, method, path, proof string) *httptest.ResponseRecorder {
	r := httptest.NewRequest(method, path, nil)
	if proof != "" {
		r.Header.Set(access.Header, proof)
	}
	w := httptest.NewRecorder()
	app.ServeHTTP(w, r)
	return w
}

func proofFor(t *testing.T, a *devaccess.Access) string {
	t.Helper()
	proof, err := a.Proof("alex@example.com", access.Site)
	if err != nil {
		t.Fatal(err)
	}
	return proof
}

func newApp(log *bytes.Buffer) http.Handler {
	return New(app.Files, access.New(team, audiences), slog.New(slog.NewTextHandler(log, nil)))
}

func TestNobodyGetsAnythingWithoutAGoodProof(t *testing.T) {
	t.Parallel()
	otherTeam, err := devaccess.New(team, audiences)
	if err != nil {
		t.Fatal(err)
	}
	otherApp, err := devaccess.New(team, map[access.Part]string{access.Site: strings.Repeat("b", 64)})
	if err != nil {
		t.Fatal(err)
	}
	app := newApp(&bytes.Buffer{})
	for name, proof := range map[string]string{
		"none": "", "made up": "alex@example.com", "signed by another": proofFor(t, otherTeam), "another application's": proofFor(t, otherApp),
	} {
		for _, path := range []string{"/", "/index.html", "/js/main.js", "/js/data.js", "/fonts/inter-400.woff2", "/nothing", "/health"} {
			for _, method := range []string{http.MethodGet, http.MethodHead, http.MethodPost} {
				if w := ask(app, method, path, proof); w.Code != http.StatusForbidden || w.Body.Len() != 0 {
					t.Errorf("proof %s, %s %s: %d with %d bytes", name, method, path, w.Code, w.Body.Len())
				}
			}
		}
	}
}

func TestASignedInPersonGetsThePage(t *testing.T) {
	t.Parallel()
	app, proof := newApp(&bytes.Buffer{}), proofFor(t, signIn)
	for path, kind := range map[string]string{
		"/": "text/html", "/js/main.js": "text/javascript", "/css/tokens.css": "text/css", "/fonts/inter-400.woff2": "font/woff2",
	} {
		w := ask(app, http.MethodGet, path, proof)
		if w.Code != http.StatusOK || !strings.HasPrefix(w.Header().Get("Content-Type"), kind) || w.Body.Len() == 0 {
			t.Errorf("%s: %d, %s, %d bytes", path, w.Code, w.Header().Get("Content-Type"), w.Body.Len())
		}
	}
	for _, path := range []string{"/js/", "/fonts/", "/viewer.html", "/embed.go", "/nothing"} {
		if w := ask(app, http.MethodGet, path, proof); w.Code != http.StatusNotFound {
			t.Errorf("%s: %d, want 404", path, w.Code)
		}
	}
	if w := ask(app, http.MethodPost, "/", proof); w.Code != http.StatusMethodNotAllowed {
		t.Errorf("POST /: %d, want 405", w.Code)
	}
}

func TestEveryAnswerCarriesTheSafetyHeaders(t *testing.T) {
	t.Parallel()
	app := newApp(&bytes.Buffer{})
	for _, proof := range []string{"", proofFor(t, signIn)} {
		h := ask(app, http.MethodGet, "/", proof).Header()
		if h.Get("Content-Security-Policy") != pageRules || h.Get("X-Frame-Options") != "DENY" ||
			h.Get("X-Content-Type-Options") != "nosniff" || h.Get("Cache-Control") != "no-store" {
			t.Errorf("headers: %v", h)
		}
	}
}

func TestTheLogNamesNobody(t *testing.T) {
	t.Parallel()
	var log bytes.Buffer
	app, proof := newApp(&log), proofFor(t, signIn)
	ask(app, http.MethodGet, "/?q=private-words", proof)
	ask(app, http.MethodGet, "/", proof+"x")
	for _, private := range []string{"alex@", "private-words", proof} {
		if strings.Contains(log.String(), private) {
			t.Errorf("the log holds %q", private[:min(len(private), 20)])
		}
	}
	if !strings.Contains(log.String(), "refused") {
		t.Error("the refusal is not in the log")
	}
}
