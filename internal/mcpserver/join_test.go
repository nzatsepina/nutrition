package mcpserver

import (
	"io"
	"net/http"
	"strings"
	"testing"
)

func TestAPageOfAnotherSiteIsToldNothingAndJoinsNobody(t *testing.T) {
	t.Parallel()
	h := newHome(t)
	for _, call := range []string{listTools, "[" + listTools + "]"} {
		r, err := http.NewRequestWithContext(t.Context(), http.MethodPost, h.url, strings.NewReader(call))
		if err != nil {
			t.Fatal(err)
		}
		r.Header.Set("Origin", "https://elsewhere.example.com")
		res, err := http.DefaultClient.Do(r)
		if err != nil {
			t.Fatal(err)
		}
		body, err := io.ReadAll(res.Body)
		_ = res.Body.Close()
		if err != nil {
			t.Fatal(err)
		}
		if res.StatusCode != http.StatusForbidden || len(body) != 0 {
			t.Errorf("%d %q, want 403 and nothing", res.StatusCode, body)
		}
	}
	s, err := h.planner.Snapshot(t.Context(), sam)
	if err != nil {
		t.Fatal(err)
	}
	if len(s.People) != 1 {
		t.Errorf("%d people, want only the one reading", len(s.People))
	}
}
