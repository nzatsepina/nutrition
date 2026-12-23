// Command dev opens the app on this machine. It plays the sign-in, so that the page is served with
// all its checks and calls nobody outside.
//
//	dev                    the preview: the app's page on an invented household, which saves nothing
//	dev -app               the app itself, saving in a temporary folder that is removed at the end
//	dev -app -data folder  the app itself, saving in that folder
//
// A request with a Dev-Email header is signed in as whoever it names.
package main

import (
	"context"
	"errors"
	"flag"
	"fmt"
	"io"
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
	"github.com/nzatsepina/nutrition/cmd/internal/server"
	"github.com/nzatsepina/nutrition/internal/access"
	"github.com/nzatsepina/nutrition/internal/devaccess"
	"github.com/nzatsepina/nutrition/internal/web"
	"github.com/nzatsepina/nutrition/preview"
)

const (
	team   = "example.cloudflareaccess.com"
	person = "alex@example.com" // whoever signs in without saying otherwise
)

type options struct {
	port int // 0 takes a free one
	app  bool
	data string // empty means a temporary folder
}

func main() {
	var o options
	flag.IntVar(&o.port, "port", 8080, "the port on 127.0.0.1; 0 takes a free one")
	flag.BoolVar(&o.app, "app", false, "the app itself, saving what is done, in place of the preview")
	flag.StringVar(&o.data, "data", "", "with -app, the folder to save in")
	flag.Parse()
	ctx, stop := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	defer stop()
	if err := run(ctx, o, os.Stdout); err != nil {
		fmt.Fprintln(os.Stderr, err)
		os.Exit(1)
	}
}

// run serves until ctx is done, and writes the address to out once it listens.
func run(ctx context.Context, o options, out io.Writer) (err error) {
	if o.data != "" && !o.app {
		return errors.New("-data goes with -app: the preview saves nothing")
	}
	audiences := map[access.Part]string{access.Site: strings.Repeat("a", 64), access.MCP: strings.Repeat("c", 64)}
	signIn, err := devaccess.New(team, audiences)
	if err != nil {
		return err
	}
	// The app fetches the sign-in's public keys through this, as it always does.
	http.DefaultTransport = signIn

	listener, err := net.Listen("tcp", fmt.Sprintf("127.0.0.1:%d", o.port))
	if err != nil {
		return fmt.Errorf("%w; -port takes another one", err)
	}
	log := slog.New(slog.NewTextHandler(os.Stderr, &slog.HandlerOptions{Level: slog.LevelWarn}))
	check := access.New(team, audiences)
	front := func(app http.Handler) http.Handler { return signIn.Front(app, person) }

	if o.app {
		if o.data == "" {
			if o.data, err = os.MkdirTemp("", "nutrition-dev-"); err != nil {
				return errors.Join(err, listener.Close())
			}
			defer func() { err = errors.Join(err, os.RemoveAll(o.data)) }()
		}
		_, _ = fmt.Fprintf(out, "http://%s\n", listener.Addr())
		return server.Run(ctx, server.Options{Data: o.data, Check: check, Site: listener, Front: front, Log: log})
	}

	files, err := previewFiles()
	if err != nil {
		return err
	}
	site := web.NewServer(front(web.New(files, check, log)), log)
	go func() {
		<-ctx.Done()
		_ = site.Close()
	}()
	_, _ = fmt.Fprintf(out, "http://%s\n", listener.Addr())
	if err := site.Serve(listener); !errors.Is(err, http.ErrServerClosed) {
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
