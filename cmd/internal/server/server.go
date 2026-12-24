// Package server runs the whole app on a folder of saved data.
package server

import (
	"context"
	"errors"
	"fmt"
	"io"
	"log/slog"
	"net"
	"net/http"
	"sync"
	"time"

	"github.com/nzatsepina/nutrition/app"
	"github.com/nzatsepina/nutrition/internal/access"
	"github.com/nzatsepina/nutrition/internal/api"
	"github.com/nzatsepina/nutrition/internal/mcpserver"
	"github.com/nzatsepina/nutrition/internal/planner"
	"github.com/nzatsepina/nutrition/internal/store"
	"github.com/nzatsepina/nutrition/internal/web"
)

// shutdownWait stays under the 10 seconds docker stop allows.
const shutdownWait = 8 * time.Second

// Options says where the app keeps its data and where it answers.
type Options struct {
	Data  string // the folder, made if need be
	Check *access.Checker
	Site  net.Listener
	// Health may be left out.
	Health net.Listener
	// Front may stand something before the site.
	Front func(http.Handler) http.Handler
	Log   *slog.Logger
}

// Run serves until ctx is done, and closes the listeners.
func Run(ctx context.Context, o Options) (err error) {
	defer func() {
		// A server that served has closed its own.
		for _, l := range []net.Listener{o.Site, o.Health} {
			if l != nil {
				_ = l.Close()
			}
		}
	}()
	db, err := store.Open(ctx, o.Data)
	if err != nil {
		return err
	}
	defer func() { err = errors.Join(err, db.Close()) }()

	p := planner.New(db, time.Now)
	a := api.New(p, o.Log)
	handler := web.New(app.Files, o.Check, o.Log, web.Handlers{API: a, MCP: mcpserver.New(p, o.Log)})
	if o.Front != nil {
		handler = o.Front(handler)
	}

	// The database is closed only once the work beside the servers has ended.
	var beside sync.WaitGroup
	defer beside.Wait()
	besideCtx, endBeside := context.WithCancel(ctx)
	defer endBeside()
	beside.Go(func() { store.KeepBackups(besideCtx, db, o.Data, time.Now, o.Log) })
	beside.Go(func() { keepSettled(besideCtx, p.Settle, o.Log) })

	site := web.NewServer(handler, o.Log)
	site.RegisterOnShutdown(a.EndStreams)
	servers := []*http.Server{site}
	served := make(chan error, 2)
	go func() { served <- site.Serve(o.Site) }()
	if o.Health != nil {
		health := &http.Server{Handler: healthHandler(), ReadHeaderTimeout: 5 * time.Second}
		servers = append(servers, health)
		go func() { served <- health.Serve(o.Health) }()
	}
	o.Log.Info("serving")

	select {
	case <-ctx.Done():
	case err = <-served:
		err = fmt.Errorf("a server stopped: %w", err)
	}
	closing, done := context.WithTimeout(context.Background(), shutdownWait)
	defer done()
	for _, s := range servers {
		if late := s.Shutdown(closing); late != nil {
			err = errors.Join(err, late, s.Close())
		}
	}
	return err
}

// keepSettled settles the days that have passed at the start of every minute. Every midnight falls
// on one, whatever the household's zone has become, and a clock that was set or a machine that
// slept is caught up with within a minute.
func keepSettled(ctx context.Context, settle func(context.Context) error, log *slog.Logger) {
	for {
		if err := settle(ctx); err != nil && ctx.Err() == nil {
			log.Error("settling the passed days failed", "err", err)
		}
		now := time.Now()
		select {
		case <-ctx.Done():
			return
		case <-time.After(now.Truncate(time.Minute).Add(time.Minute).Sub(now)):
		}
	}
}

func healthHandler() http.Handler {
	mux := http.NewServeMux()
	mux.HandleFunc("GET /health", func(w http.ResponseWriter, _ *http.Request) { _, _ = io.WriteString(w, "ok\n") })
	return mux
}
