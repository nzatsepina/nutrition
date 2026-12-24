package mcpserver

import (
	"context"
	"io"
	"log/slog"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/nzatsepina/nutrition/app"
	"github.com/nzatsepina/nutrition/internal/access"
	"github.com/nzatsepina/nutrition/internal/planner"
	"github.com/nzatsepina/nutrition/internal/store"
	"github.com/nzatsepina/nutrition/internal/web"
)

func TestConnectingClaudeAndUsingNoToolJoinsTheHousehold(t *testing.T) {
	t.Parallel()
	h := newHome(t)
	if _, err := h.claude(alex).ListTools(t.Context(), nil); err != nil {
		t.Fatal(err)
	}
	s, err := h.planner.Snapshot(t.Context(), sam)
	if err != nil {
		t.Fatal(err)
	}
	if s.Me.Role != planner.RoleMember || len(s.People) != 2 {
		t.Errorf("who comes after is %q among %d, want a member among 2", s.Me.Role, len(s.People))
	}
}

func TestAFailureToJoinIsNotAnsweredAsSuccess(t *testing.T) {
	t.Parallel()
	db, err := store.Open(context.Background(), t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	if err := db.Close(); err != nil {
		t.Fatal(err)
	}
	log := slog.New(slog.DiscardHandler)
	mcp := New(planner.New(db, time.Now), log)
	s := httptest.NewServer(signIn.Front(web.New(app.Files, access.New(team, audiences), log, web.Handlers{MCP: mcp}), alex))
	t.Cleanup(s.Close)
	if status, body := post(t, s.URL+"/mcp", "", ""); status != http.StatusInternalServerError || strings.Contains(body, "read_week") {
		t.Errorf("%d %s, want 500 and no tools", status, body)
	}
}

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
