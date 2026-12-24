// Package web serves the page, the API and Claude, each only to somebody Cloudflare Access has signed in.
package web

import (
	"cmp"
	"context"
	"io/fs"
	"log/slog"
	"net/http"
	"strings"
	"time"

	"github.com/nzatsepina/nutrition/internal/access"
)

// Handlers answer beside the page. Either may be left out.
type Handlers struct {
	API http.Handler // everything under /api/
	MCP http.Handler // /mcp
}

// Email gives the address, in lower case, of whoever signed in to make this request.
func Email(ctx context.Context) string {
	email, _ := ctx.Value(emailKey{}).(string)
	return email
}

type emailKey struct{}

// New serves these files and handlers. A request without a good proof learns nothing, not even which paths there are.
func New(files fs.FS, check *access.Checker, log *slog.Logger, handlers ...Handlers) http.Handler {
	mux := http.NewServeMux()
	pages := http.FileServerFS(files)
	mux.HandleFunc("GET /", func(w http.ResponseWriter, r *http.Request) {
		// The file server would list a folder.
		if r.URL.Path != "/" && strings.HasSuffix(r.URL.Path, "/") {
			http.NotFound(w, r)
			return
		}
		pages.ServeHTTP(w, r)
	})
	var h Handlers
	if len(handlers) > 0 {
		h = handlers[0]
	}
	if h.API == nil {
		h.API = http.NotFoundHandler()
	}
	if h.MCP == nil {
		h.MCP = http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) { w.WriteHeader(http.StatusForbidden) })
	}
	page := signedIn(mux, access.Site, check, log)
	api := signedIn(SameOrigin(limited(h.API)), access.Site, check, log)
	// Claude's handler calls SameOrigin itself, so that it holds wherever it is mounted.
	mcp := signedIn(limited(h.MCP), access.MCP, check, log)
	// A ServeMux here would redirect an unclean path before anybody had signed in.
	parts := http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch {
		case r.URL.Path == "/mcp":
			r.Pattern = "/mcp"
			mcp.ServeHTTP(w, r)
		case strings.HasPrefix(r.URL.Path, "/api/"):
			r.Pattern = "/api/"
			api.ServeHTTP(w, r)
		default:
			page.ServeHTTP(w, r)
		}
	})
	return logged(secured(parts), log)
}

// SameOrigin refuses, saying nothing, a browser's request to change something from another site's page.
func SameOrigin(next http.Handler) http.Handler {
	protection := http.NewCrossOriginProtection()
	protection.SetDenyHandler(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		w.WriteHeader(http.StatusForbidden)
	}))
	return protection.Handler(next)
}

const (
	bodyLimit    = 1 << 20
	pictureLimit = 5 << 19 // room for a 2 MB picture and what is sent around it
)

func limited(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		limit := int64(bodyLimit)
		if r.URL.Path == "/api/picture" {
			limit = pictureLimit
		}
		r.Body = http.MaxBytesReader(w, r.Body, limit)
		next.ServeHTTP(w, r)
	})
}

func signedIn(next http.Handler, part access.Part, check *access.Checker, log *slog.Logger) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		email, err := check.Email(r.Header, part)
		if err != nil {
			log.Warn("refused", "err", err)
			w.WriteHeader(http.StatusForbidden)
			return
		}
		in := r.WithContext(context.WithValue(r.Context(), emailKey{}, email))
		next.ServeHTTP(w, in)
		// A handler's own router names a closer route, on its copy of the request.
		if r.Pattern != "" {
			r.Pattern = cmp.Or(in.Pattern, r.Pattern)
		}
	})
}

// pageRules allows only the site's own files, the page's empty icon and its own picture drafts.
const pageRules = "default-src 'none'; script-src 'self'; style-src 'self'; font-src 'self'; " +
	"img-src 'self' blob: data:; connect-src 'self'; form-action 'self'; base-uri 'none'; frame-ancestors 'none'"

func secured(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		h := w.Header()
		h.Set("Content-Security-Policy", pageRules)
		h.Set("X-Content-Type-Options", "nosniff")
		h.Set("Referrer-Policy", "no-referrer")
		h.Set("X-Frame-Options", "DENY")
		h.Set("Permissions-Policy", "camera=(), microphone=(), geolocation=(), payment=(), usb=(), serial=(), bluetooth=()")
		h.Set("Cross-Origin-Opener-Policy", "same-origin")
		h.Set("Cross-Origin-Resource-Policy", "same-origin")
		h.Set("Cache-Control", "no-store")
		next.ServeHTTP(w, r)
	})
}

type statusWriter struct {
	http.ResponseWriter
	status int
}

func (w *statusWriter) WriteHeader(status int) {
	w.status = status
	w.ResponseWriter.WriteHeader(status)
}

// Unwrap lets http.ResponseController flush, and lift the write timeout for one answer.
func (w *statusWriter) Unwrap() http.ResponseWriter { return w.ResponseWriter }

// logged writes one line for each request, without its query or who made it. Where a path may hold an
// id, the line has the route's pattern instead.
func logged(next http.Handler, log *slog.Logger) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		start := time.Now()
		sw := &statusWriter{ResponseWriter: w, status: http.StatusOK}
		next.ServeHTTP(sw, r)
		log.Info("request", "method", r.Method, "route", cmp.Or(r.Pattern, r.URL.Path), "status", sw.status, "ms", time.Since(start).Milliseconds())
	})
}

func NewServer(h http.Handler, log *slog.Logger) *http.Server {
	return &http.Server{
		Handler:           h,
		ReadHeaderTimeout: 10 * time.Second,
		ReadTimeout:       time.Minute,
		WriteTimeout:      time.Minute,
		IdleTimeout:       2 * time.Minute,
		MaxHeaderBytes:    64 << 10,
		ErrorLog:          slog.NewLogLogger(log.Handler(), slog.LevelWarn),
	}
}
