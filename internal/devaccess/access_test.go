package devaccess_test

import (
	"net/http"
	"net/http/httptest"
	"os"
	"strings"
	"testing"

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

func TestTheFrontSignsInToThePartThePathBelongsTo(t *testing.T) {
	t.Parallel()
	check := access.New(team, audiences)
	for _, c := range []struct {
		path, asks, want string
		part             access.Part
	}{
		{"/", "", "alex@example.com", access.Site},
		{"/api/state", "sam@example.com", "sam@example.com", access.Site},
		{"/mcp", "", "alex@example.com", access.MCP},
		{"/mcp", "sam@example.com", "sam@example.com", access.MCP},
	} {
		var got string
		var err error
		app := http.HandlerFunc(func(_ http.ResponseWriter, r *http.Request) { got, err = check.Email(r.Header, c.part) })
		r := httptest.NewRequest(http.MethodGet, c.path, nil)
		if c.asks != "" {
			r.Header.Set(devaccess.EmailHeader, c.asks)
		}
		signIn.Front(app, "alex@example.com").ServeHTTP(httptest.NewRecorder(), r)
		if err != nil || got != c.want {
			t.Errorf("%s as %q: %q, %v", c.path, c.asks, got, err)
		}
	}
}
