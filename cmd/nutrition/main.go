// Command nutrition serves the meal planner.
//
//	nutrition           serves the site, with every setting in the environment and its data in /data
//	nutrition health    asks the running app whether it is well, and exits 0 or 1
package main

import (
	"context"
	"errors"
	"fmt"
	"log/slog"
	"net"
	"net/http"
	"os"
	"os/signal"
	"syscall"
	"time"
	// The image's own zone files leave out the old names a browser may still send.
	_ "time/tzdata"

	"github.com/nzatsepina/nutrition/cmd/internal/server"
	"github.com/nzatsepina/nutrition/internal/access"
	"github.com/nzatsepina/nutrition/internal/config"
)

const (
	siteAddress   = ":8080"
	healthAddress = "127.0.0.1:8081"
	dataDir       = "/data" // the image's volume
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
	return serve(ctx, c, dataDir, site, well, log)
}

// serve runs the app on these listeners, with its data in that folder, until ctx is done, and
// closes them.
func serve(ctx context.Context, c config.Config, data string, site, well net.Listener, log *slog.Logger) error {
	return server.Run(ctx, server.Options{
		Data: data, Check: access.New(c.Team, c.Audiences), Site: site, Health: well, Log: log,
	})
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
