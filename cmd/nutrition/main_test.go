package main

import (
	"context"
	"log/slog"
	"net"
	"net/http"
	"strings"
	"testing"
	"time"

	"github.com/nzatsepina/nutrition/internal/access"
	"github.com/nzatsepina/nutrition/internal/config"
)

func listen(t *testing.T) net.Listener {
	t.Helper()
	l, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	return l
}

func TestTheAppServesIsWellAndStops(t *testing.T) {
	t.Parallel()
	ctx, stop := context.WithCancel(t.Context())
	defer stop()
	site, well := listen(t), listen(t)
	c := config.Config{Team: "example.cloudflareaccess.com", Audiences: map[access.Part]string{access.Site: strings.Repeat("a", 64)}}
	ended := make(chan error, 1)
	go func() { ended <- serve(ctx, c, site, well, slog.New(slog.DiscardHandler)) }()

	wellAt := "http://" + well.Addr().String() + "/health"
	if err := health(ctx, wellAt); err != nil {
		t.Errorf("not well: %v", err)
	}
	resp, err := http.Get("http://" + site.Addr().String() + "/")
	if err != nil {
		t.Fatal(err)
	}
	_ = resp.Body.Close()
	if resp.StatusCode != http.StatusForbidden {
		t.Errorf("a stranger got %d", resp.StatusCode)
	}

	stop()
	select {
	case err := <-ended:
		if err != nil {
			t.Errorf("stopped with %v", err)
		}
	case <-time.After(5 * time.Second):
		t.Fatal("did not stop")
	}
	if health(t.Context(), wellAt) == nil {
		t.Error("still well after it stopped")
	}
}

func TestAnUnknownCommandIsRefused(t *testing.T) {
	t.Parallel()
	if err := run(t.Context(), []string{"serve"}, slog.New(slog.DiscardHandler)); err == nil {
		t.Error("taken")
	}
}
