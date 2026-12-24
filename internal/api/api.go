// Package api is what the page talks to: the household's snapshot, its commands, word of each
// change, and people's pictures. It holds no rules of its own.
package api

import (
	"context"
	"encoding/json"
	"errors"
	"io"
	"log/slog"
	"mime"
	"net/http"
	"strconv"
	"sync"
	"time"

	"github.com/nzatsepina/nutrition/internal/planner"
	"github.com/nzatsepina/nutrition/internal/web"
)

const (
	timeZoneHeader = "Nutrition-Time-Zone"
	personHeader   = "For-Person"
	heartbeat      = 25 * time.Second
	// writeWait stays under the time the program gives its connections to close.
	writeWait = 5 * time.Second
)

// pageCommands are the changes the page may ask for. The planner may know others, for Claude.
var pageCommands = map[string]bool{
	"dish.create": true, "dish.update": true, "dish.remove": true, "dish.restore": true,
	"meal.put": true, "plan.fill": true, "taste.set": true,
	"eaten.put": true, "eaten.remove": true,
	"shop.tick": true, "shop.untick": true, "shop.add": true, "shop.remove": true, "shop.move": true,
	"kitchen.create": true, "kitchen.update": true, "kitchen.step": true, "kitchen.remove": true, "kitchen.restore": true,
	"me.profile": true, "me.body": true, "me.targets": true, "me.settings": true, "member.role": true,
	"supplement.create": true, "supplement.update": true, "supplement.remove": true, "supplement.restore": true,
}

// API serves everything under /api/. It expects to stand behind web, which says who has signed in.
type API struct {
	planner *planner.Planner
	log     *slog.Logger
	mux     *http.ServeMux
	beat    time.Duration
	ending  chan struct{}
	end     sync.Once
}

// New makes the handler. Give EndStreams to the server's RegisterOnShutdown.
func New(p *planner.Planner, log *slog.Logger) *API {
	a := &API{planner: p, log: log, mux: http.NewServeMux(), beat: heartbeat, ending: make(chan struct{})}
	a.mux.HandleFunc("GET /api/state", a.state)
	a.mux.HandleFunc("POST /api/commands", a.command)
	a.mux.HandleFunc("GET /api/events", a.events)
	a.mux.HandleFunc("POST /api/picture", a.setPicture)
	a.mux.HandleFunc("GET /api/picture/{id}", a.picture)
	return a
}

// ServeHTTP passes the request on as it is, so that the log learns the route that matched.
func (a *API) ServeHTTP(w http.ResponseWriter, r *http.Request) { a.mux.ServeHTTP(w, r) }

// EndStreams ends every open stream of events, and any opened later.
func (a *API) EndStreams() { a.end.Do(func() { close(a.ending) }) }

func signedIn(r *http.Request) (context.Context, string) {
	ctx := planner.WithTimeZone(r.Context(), r.Header.Get(timeZoneHeader))
	return ctx, web.Email(ctx)
}

func (a *API) state(w http.ResponseWriter, r *http.Request) {
	ctx, email := signedIn(r)
	s, err := a.planner.Snapshot(ctx, email)
	if err != nil {
		a.fail(w, r, err)
		return
	}
	a.send(w, r, http.StatusOK, s)
}

// answer is what a change gets back: the household as it now is, and why if it was refused.
type answer struct {
	Code     planner.Code     `json:"code,omitempty"`
	Snapshot planner.Snapshot `json:"snapshot"`
}

func (a *API) command(w http.ResponseWriter, r *http.Request) {
	// A form on another site cannot send this type.
	if t, _, err := mime.ParseMediaType(r.Header.Get("Content-Type")); err != nil || t != "application/json" {
		a.refuse(w, r, http.StatusBadRequest, planner.Invalid)
		return
	}
	body, ok := a.body(w, r)
	if !ok {
		return
	}
	var c planner.Command
	// A page says who it made a change for, as whoever is signed in may since have changed.
	if err := json.Unmarshal(body, &c); err != nil || c.ID == "" || c.For == "" || !pageCommands[c.Type] {
		a.refuse(w, r, http.StatusBadRequest, planner.Invalid)
		return
	}
	ctx, email := signedIn(r)
	_, err := a.planner.Do(ctx, email, c)
	a.changed(w, r, err)
}

// changed answers a request for a change, which ended with err.
func (a *API) changed(w http.ResponseWriter, r *http.Request, err error) {
	status := http.StatusOK
	var out answer
	var refusal *planner.Refusal
	switch {
	case errors.As(err, &refusal):
		status, out.Code = http.StatusConflict, refusal.Code
	case err != nil:
		a.fail(w, r, err)
		return
	}
	ctx, email := signedIn(r)
	if out.Snapshot, err = a.planner.Snapshot(ctx, email); err != nil {
		a.fail(w, r, err)
		return
	}
	a.send(w, r, status, out)
}

// events streams the revision: the current one at once, then each newer one, with beats between.
func (a *API) events(w http.ResponseWriter, r *http.Request) {
	// Subscribing first leaves no gap between the current revision and the next.
	revisions, stop := a.planner.Subscribe()
	defer stop()
	ctx, email := signedIn(r)
	epoch, sent, err := a.planner.Revision(ctx, email)
	if err != nil {
		a.fail(w, r, err)
		return
	}

	h := w.Header()
	h.Set("Content-Type", "text/event-stream")
	h.Set("Cache-Control", "no-store")
	h.Set("X-Accel-Buffering", "no")
	if r.Method == http.MethodHead {
		return
	}
	stream := http.NewResponseController(w)
	// The server's limit on a whole answer would cut the stream, so each write has its own.
	write := func(text string) bool {
		if stream.SetWriteDeadline(time.Now().Add(writeWait)) != nil {
			return false
		}
		if _, err := io.WriteString(w, text); err != nil || stream.Flush() != nil {
			return false
		}
		return stream.SetWriteDeadline(time.Time{}) == nil
	}
	// The epoch is letters and digits, so it needs no escaping.
	tell := func(revision int64) bool {
		return write(`data: {"epoch":"` + epoch + `","revision":` + strconv.FormatInt(revision, 10) + "}\n\n")
	}
	if !tell(sent) {
		return
	}

	beats := time.NewTicker(a.beat)
	defer beats.Stop()
	for {
		ok := true
		select {
		case <-r.Context().Done():
			return
		case <-a.ending:
			return
		case <-beats.C:
			// Not a comment line, which the page could not see.
			ok = write("event: beat\ndata: {}\n\n")
		case revision := <-revisions:
			if revision > sent {
				sent = revision
				ok = tell(sent)
			}
		}
		if !ok {
			return
		}
	}
}

func (a *API) setPicture(w http.ResponseWriter, r *http.Request) {
	data, ok := a.body(w, r)
	if !ok {
		return
	}
	person := r.Header.Get(personHeader)
	if person == "" {
		a.refuse(w, r, http.StatusBadRequest, planner.Invalid)
		return
	}
	ctx, email := signedIn(r)
	err := a.planner.CheckPerson(ctx, email, person)
	if err == nil {
		err = a.planner.SavePicture(ctx, email, data)
	}
	a.changed(w, r, err)
}

func (a *API) picture(w http.ResponseWriter, r *http.Request) {
	ctx, email := signedIn(r)
	mediaType, data, err := a.planner.Picture(ctx, email, r.PathValue("id"))
	var refusal *planner.Refusal
	switch {
	case errors.As(err, &refusal):
		a.refuse(w, r, http.StatusNotFound, refusal.Code)
		return
	case err != nil:
		a.fail(w, r, err)
		return
	}
	w.Header().Set("Content-Type", mediaType)
	w.Header().Set("Cache-Control", "private, max-age=86400")
	_, _ = w.Write(data)
}

// body reads the request's body, or answers for it.
func (a *API) body(w http.ResponseWriter, r *http.Request) ([]byte, bool) {
	data, err := io.ReadAll(r.Body)
	var tooLarge *http.MaxBytesError
	switch {
	case errors.As(err, &tooLarge):
		a.refuse(w, r, http.StatusRequestEntityTooLarge, planner.Invalid)
	case err != nil:
		// Not the page's fault, so it is to keep the change and send it again.
		a.fail(w, r, err)
	}
	return data, err == nil
}

func (a *API) refuse(w http.ResponseWriter, r *http.Request, status int, code planner.Code) {
	a.send(w, r, status, struct {
		Code planner.Code `json:"code"`
	}{code})
}

func (a *API) send(w http.ResponseWriter, r *http.Request, status int, v any) {
	body, err := json.Marshal(v)
	if err != nil {
		a.fail(w, r, err)
		return
	}
	w.Header().Set("Content-Type", "application/json")
	w.Header().Set("Cache-Control", "no-store")
	w.WriteHeader(status)
	_, _ = w.Write(body)
}

// fail answers that something went wrong, without saying what: the page tries again.
func (a *API) fail(w http.ResponseWriter, r *http.Request, err error) {
	if r.Context().Err() == nil {
		a.log.Error("api", "route", r.Pattern, "err", err)
	}
	w.WriteHeader(http.StatusInternalServerError)
}
