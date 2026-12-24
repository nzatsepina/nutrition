// Package mcpserver is what a person's Claude talks to. It turns tools into the planner's reads and
// changes and holds no rules of its own.
package mcpserver

import (
	"bufio"
	"cmp"
	"context"
	"crypto/rand"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log/slog"
	"net/http"
	"strings"

	"github.com/modelcontextprotocol/go-sdk/mcp"

	"github.com/nzatsepina/nutrition/internal/planner"
	"github.com/nzatsepina/nutrition/internal/web"
)

// New makes the handler for /mcp. It expects to stand behind web, which says who has signed in.
func New(p *planner.Planner, log *slog.Logger) http.Handler {
	cache := mcp.NewSchemaCache()
	served := mcp.NewStreamableHTTPHandler(func(r *http.Request) *mcp.Server {
		return newServer(&household{planner: p, email: web.Email(r.Context())}, cache, log)
	}, &mcp.StreamableHTTPOptions{
		Stateless:    true,
		JSONResponse: true,
		// It would refuse a proxy on the same machine, which arrives on loopback under the public
		// name. Every request here has proof of who signed in.
		DisableLocalhostProtection: true,
	})
	joined := web.SameOrigin(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		// Admitted is joined, though no tool is ever called: the first to join is the admin.
		// Asking for the revision signs the person in and reads nothing else of theirs.
		if _, _, err := p.Revision(r.Context(), web.Email(r.Context())); err != nil {
			log.Error("mcp sign-in failed", "err", err)
			http.Error(w, "Something went wrong in the app.", http.StatusInternalServerError)
			return
		}
		if isList(r) {
			http.Error(w, "Send one call in each request.", http.StatusBadRequest)
			return
		}
		served.ServeHTTP(w, r)
	}))
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if web.Email(r.Context()) == "" {
			w.WriteHeader(http.StatusForbidden)
			return
		}
		joined.ServeHTTP(w, r)
	})
}

// isList reports whether the body is a list of calls, which the SDK still takes from a client that
// names no protocol version. One short list could ask for any amount of work and memory.
func isList(r *http.Request) bool {
	body := bufio.NewReader(r.Body)
	r.Body = struct {
		io.Reader
		io.Closer
	}{body, r.Body}
	for {
		b, err := body.ReadByte()
		if err != nil {
			return false // the SDK reads on and meets the same
		}
		if !strings.ContainsRune(" \t\r\n", rune(b)) {
			_ = body.UnreadByte()
			return b == '['
		}
	}
}

// household answers one person's tools.
type household struct {
	planner *planner.Planner
	email   string
	log     *slog.Logger
	server  *mcp.Server
	// tools holds the names offered, the only ones the log repeats.
	tools map[string]bool
}

func newServer(h *household, cache *mcp.SchemaCache, log *slog.Logger) *mcp.Server {
	h.log, h.tools = log, map[string]bool{}
	h.server = mcp.NewServer(&mcp.Implementation{Name: "nutrition", Title: "Meal planner", Version: "1"},
		&mcp.ServerOptions{Instructions: instructions, SchemaCache: cache,
			// Left to itself the SDK says the tool list may change, and holds open a request for that news,
			// which a stop would wait on.
			Capabilities: &mcp.ServerCapabilities{Tools: &mcp.ToolCapabilities{}}})
	h.reads()
	h.writes()
	h.eatenTools()
	h.server.AddReceivingMiddleware(logged(log, h.tools))
	return h.server
}

// do makes a change under an id of its own, for whoever is signed in.
func (h *household) do(ctx context.Context, kind string, args any) (planner.Result, error) {
	raw, err := json.Marshal(args)
	if err != nil {
		return planner.Result{}, err
	}
	return h.planner.Do(ctx, h.email, planner.Command{ID: rand.Text(), Type: kind, Args: raw})
}

// refusal is why a tool did nothing, in words Claude can act on.
type refusal struct {
	Code    planner.Code `json:"code"`
	Message string       `json:"message"`
	// Dish is the one in the way.
	Dish *planner.Dish `json:"dish,omitempty"`
	// Record is the person's own record in the way.
	Record *planner.Eaten `json:"record,omitempty"`
}

func (r *refusal) Error() string { return r.Message }

type failure struct {
	Error *refusal `json:"error"`
}

var messages = map[planner.Code]string{
	planner.Changed:      "What is saved is no longer what this change was made for. Read it again before trying.",
	planner.NotFound:     "There is nothing with that id. Read the list again and use the id it gives.",
	planner.NotAllowed:   "This person may not do that.",
	planner.NotRemovable: "That row is there because planned meals need it. It goes when it is bought, or when the plan or the kitchen changes.",
	planner.NoDishes:     "No saved dish can fill those days. Add dishes that suit breakfast, main or other; a dish anyone marked Never is not used.",
	planner.TooLate:      "The day it was bought for has passed, so the tick can no longer be undone. Correct the kitchen item if it is wrong.",
	planner.Invalid:      "The household's rules do not accept those values.",
	planner.Exists:       "The household already has a dish of this name, given here. Use it, change it with edit_dish, or choose another name.",
}

func refuse(code planner.Code, message string) error {
	return &refusal{Code: code, Message: message}
}

// otherwise says message, in place of the usual words, where err is a refusal with this code.
func otherwise(err error, code planner.Code, message string) error {
	var r *planner.Refusal
	if errors.As(err, &r) && r.Code == code {
		return refuse(code, message)
	}
	return err
}

func refusalOf(err error) (*refusal, bool) {
	var own *refusal
	if errors.As(err, &own) {
		return own, true
	}
	var r *planner.Refusal
	if !errors.As(err, &r) {
		return nil, false
	}
	out := &refusal{Code: r.Code, Message: cmp.Or(messages[r.Code], messages[planner.Invalid])}
	out.Dish, _ = r.With.(*planner.Dish)
	return out, true
}

var closed = false

func reading() *mcp.ToolAnnotations {
	return &mcp.ToolAnnotations{ReadOnlyHint: true, IdempotentHint: true, DestructiveHint: &closed, OpenWorldHint: &closed}
}

// changing marks a tool that writes. destroys is for one that can replace or delete what is
// there, repeatable for one whose second call with the same arguments changes nothing.
func changing(destroys, repeatable bool) *mcp.ToolAnnotations {
	return &mcp.ToolAnnotations{DestructiveHint: &destroys, IdempotentHint: repeatable, OpenWorldHint: &closed}
}

// add offers one tool. In gives the schema the arguments are held to; raw is the arguments as
// they came, which keeps a field left out apart from one given as null.
func add[In any](h *household, name string, hints *mcp.ToolAnnotations, description string,
	run func(ctx context.Context, in In, raw json.RawMessage) (any, error),
) {
	h.tools[name] = true
	mcp.AddTool(h.server, &mcp.Tool{Name: name, Description: description, Annotations: hints},
		func(ctx context.Context, req *mcp.CallToolRequest, in In) (*mcp.CallToolResult, any, error) {
			out, err := run(ctx, in, req.Params.Arguments)
			failed := err != nil
			if failed {
				r, ok := refusalOf(err)
				if !ok {
					h.log.Error("mcp tool failed", "tool", name, "err", err)
					r = &refusal{Code: "internal", Message: "Something went wrong in the app. Read what is saved before trying again."}
				}
				out = failure{r}
			}
			data, err := json.Marshal(out)
			if err != nil {
				return nil, nil, err
			}
			return &mcp.CallToolResult{
				IsError: failed, StructuredContent: out,
				Content: []mcp.Content{&mcp.TextContent{Text: string(data)}},
			}, nil, nil
		})
}

// logged writes one line for each tool called, with its name and how it went and nothing the
// person said.
func logged(log *slog.Logger, tools map[string]bool) mcp.Middleware {
	return func(next mcp.MethodHandler) mcp.MethodHandler {
		return func(ctx context.Context, method string, req mcp.Request) (res mcp.Result, err error) {
			// The SDK runs this on its own goroutine, where a panic would end the whole program.
			defer func() {
				if p := recover(); p != nil {
					log.Error("mcp panic", "method", method, "panic", fmt.Sprintf("%T", p))
					res, err = nil, errors.New("internal error")
				}
			}()
			res, err = next(ctx, method, req)
			call, ok := req.(*mcp.CallToolRequest)
			if !ok {
				return res, err
			}
			tool := call.Params.Name
			if !tools[tool] {
				tool = "unknown"
			}
			outcome := "ok"
			if r, ok := res.(*mcp.CallToolResult); ok && r != nil && r.IsError {
				// The SDK's own errors are about arguments that do not fit the schema.
				outcome = "rejected"
				if f, ok := r.StructuredContent.(failure); ok {
					outcome = string(f.Error.Code)
				}
			}
			if err != nil {
				outcome = "failed"
			}
			log.Info("mcp", "tool", tool, "outcome", outcome)
			return res, err
		}
	}
}
