// Command nutrition serves the meal planner.
//
//	nutrition           serves the site, with every setting in the environment
//	nutrition health    asks the running app whether it is well, and exits 0 or 1
package main

import (
	"context"
	"errors"
	"fmt"
	"io"
	"log/slog"
	"net"
	"net/http"
	"os"
	"os/signal"
	"syscall"
	"time"

	"github.com/nzatsepina/nutrition/internal/access"
	"github.com/nzatsepina/nutrition/internal/config"
	"github.com/nzatsepina/nutrition/internal/web"
	"github.com/nzatsepina/nutrition/prototype"
)

const (
	siteAddress   = ":8080"
	healthAddress = "127.0.0.1:8081"
	// shutdownWait stays under the 10 seconds docker stop allows.
	shutdownWait = 8 * time.Second
)

func main() {
	ctx, stop := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	defer stop()
	log := slog.New(slog.NewJSONHandler(os.Stderr, nil))
	if err := run(ctx, os.Args[1:], log); err != nil {
		log.Error("stopped", "err", err)
		os.Exit(1)
	}
}

func run(ctx context.Context, args []string, log *slog.Logger) error {
	switch {
	case len(args) == 1 && args[0] == "health":
		return health(ctx, "http://"+healthAddress+"/health")
	case len(args) > 0:
		return fmt.Errorf("%q means nothing here; there is only health", args)
	}
	c, err := config.Load()
	if err != nil {
		return err
	}
	site, err := net.Listen("tcp", siteAddress)
	if err != nil {
		return err
	}
	well, err := net.Listen("tcp", healthAddress)
	if err != nil {
		return errors.Join(err, site.Close())
	}
	return serve(ctx, c, site, well, log)
}

// serve runs the app on these listeners until ctx is done, and closes them.
func serve(ctx context.Context, c config.Config, site, well net.Listener, log *slog.Logger) (err error) {
	server := web.NewServer(web.New(prototype.Files, access.New(c.Team, c.Audiences), log), log)
	healthServer := &http.Server{Handler: healthHandler(), ReadHeaderTimeout: 5 * time.Second}
	served := make(chan error, 2)
	go func() { served <- server.Serve(site) }()
	go func() { served <- healthServer.Serve(well) }()
	log.Info("serving")

	select {
	case <-ctx.Done():
	case err = <-served:
		err = fmt.Errorf("a server stopped: %w", err)
	}
	closing, done := context.WithTimeout(context.Background(), shutdownWait)
	defer done()
	return errors.Join(err, server.Shutdown(closing), healthServer.Shutdown(closing))
}

func healthHandler() http.Handler {
	mux := http.NewServeMux()
	mux.HandleFunc("GET /health", func(w http.ResponseWriter, _ *http.Request) { _, _ = io.WriteString(w, "ok\n") })
	return mux
}

// health asks the running app, for the image's health check, which has no shell to do it with.
func health(ctx context.Context, address string) error {
	ctx, cancel := context.WithTimeout(ctx, 4*time.Second)
	defer cancel()
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, address, nil)
	if err != nil {
		return err
	}
	resp, err := http.DefaultClient.Do(req)
	if err != nil {
		return err
	}
	_ = resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		return fmt.Errorf("the app answered %d", resp.StatusCode)
	}
	return nil
}
