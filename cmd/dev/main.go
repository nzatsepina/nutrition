// Command dev opens the development preview on this machine: the app's page on an invented household.
// It plays the sign-in, so that the page is served with all its checks and calls nobody outside.
package main

import (
	"context"
	"errors"
	"flag"
	"fmt"
	"io/fs"
	"log/slog"
	"net"
	"net/http"
	"os"
	"os/signal"
	"strings"
	"syscall"
	"testing/fstest"

	"github.com/nzatsepina/nutrition/app"
	"github.com/nzatsepina/nutrition/internal/access"
	"github.com/nzatsepina/nutrition/internal/devaccess"
	"github.com/nzatsepina/nutrition/internal/web"
	"github.com/nzatsepina/nutrition/preview"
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
	files, err := previewFiles()
	if err != nil {
		return err
	}
	page := web.New(files, access.New(team, audiences), log)
	server := web.NewServer(signIn.Front(page, "alex@example.com"), log)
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

// previewFiles lays the files out as the repository does, with the preview's page at the root.
func previewFiles() (fs.FS, error) {
	files := fstest.MapFS{}
	for folder, from := range map[string]fs.FS{"app": app.Files, "preview": preview.Files} {
		err := fs.WalkDir(from, ".", func(path string, entry fs.DirEntry, err error) error {
			if err != nil || entry.IsDir() {
				return err
			}
			data, err := fs.ReadFile(from, path)
			files[folder+"/"+path] = &fstest.MapFile{Data: data}
			return err
		})
		if err != nil {
			return nil, err
		}
	}
	files["index.html"] = files["preview/index.html"]
	return files, nil
}
