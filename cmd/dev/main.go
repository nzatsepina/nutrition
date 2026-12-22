// Command dev opens the app on this machine. It plays the sign-in, so that the app itself runs with
// all its checks and calls nobody outside.
package main

import (
	"context"
	"errors"
	"flag"
	"fmt"
	"log/slog"
	"net"
	"net/http"
	"os"
	"os/signal"
	"strings"
	"syscall"

	"github.com/nzatsepina/nutrition/internal/access"
	"github.com/nzatsepina/nutrition/internal/devaccess"
	"github.com/nzatsepina/nutrition/internal/web"
	"github.com/nzatsepina/nutrition/prototype"
)

const team = "example.cloudflareaccess.com"

func main() {
	port := flag.Int("port", 8080, "the port on 127.0.0.1; 0 takes a free one")
	flag.Parse()
	ctx, stop := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	defer stop()
	if err := run(ctx, *port); err != nil {
		fmt.Fprintln(os.Stderr, err)
		os.Exit(1)
	}
}

func run(ctx context.Context, port int) error {
	audiences := map[access.Part]string{access.Site: strings.Repeat("a", 64)}
	signIn, err := devaccess.New(team, audiences)
	if err != nil {
		return err
	}
	// The app fetches the sign-in's public keys through this, as it always does.
	http.DefaultTransport = signIn

	listener, err := net.Listen("tcp", fmt.Sprintf("127.0.0.1:%d", port))
	if err != nil {
		return fmt.Errorf("%w; -port takes another one", err)
	}
	log := slog.New(slog.NewTextHandler(os.Stderr, &slog.HandlerOptions{Level: slog.LevelWarn}))
	app := web.New(prototype.Files, access.New(team, audiences), log)
	server := web.NewServer(signIn.Front(app, "alex@example.com"), log)
	go func() {
		<-ctx.Done()
		_ = server.Close()
	}()
	fmt.Printf("http://%s\n", listener.Addr())
	if err := server.Serve(listener); !errors.Is(err, http.ErrServerClosed) {
		return err
	}
	return nil
}
