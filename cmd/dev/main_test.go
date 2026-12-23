package main

import (
	"bufio"
	"context"
	"encoding/json"
	"io"
	"net/http"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/nzatsepina/nutrition/internal/devaccess"
)

// The development program takes over the default transport, so these tests keep their own, and
// cannot run beside one another.
var client = &http.Client{Transport: &http.Transport{}, Timeout: 5 * time.Second}

func start(t *testing.T, o options) (address string, stop func()) {
	t.Helper()
	ctx, cancel := context.WithCancel(context.Background())
	printed, out := io.Pipe()
	ended := make(chan error, 1)
	go func() {
		ended <- run(ctx, o, out)
		_ = out.Close()
	}()
	var stopped bool
	stop = func() {
		if stopped {
			return
		}
		stopped = true
		cancel()
		if err := <-ended; err != nil {
			t.Errorf("stopped with %v", err)
		}
	}
	t.Cleanup(stop)
	line, err := bufio.NewReader(printed).ReadString('\n')
	if err != nil {
		t.Fatalf("no address: %v", err)
	}
	return strings.TrimSpace(line), stop
}

// name gives who the app takes the request to be from, and how many are in the household.
func name(t *testing.T, address, email string) (string, int) {
	t.Helper()
	req, err := http.NewRequestWithContext(t.Context(), http.MethodGet, address+"/api/state", nil)
	if err != nil {
		t.Fatal(err)
	}
	if email != "" {
		req.Header.Set(devaccess.EmailHeader, email)
	}
	resp, err := client.Do(req)
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = resp.Body.Close() }()
	var s struct {
		Me     struct{ Name string }
		People []struct{}
	}
	if err := json.NewDecoder(resp.Body).Decode(&s); resp.StatusCode != http.StatusOK || err != nil {
		t.Fatalf("state: %d, %v", resp.StatusCode, err)
	}
	return s.Me.Name, len(s.People)
}

func TestTheAppModeSavesInTheNamedFolderForWhoeverTheHeaderNames(t *testing.T) {
	data := t.TempDir()
	address, stop := start(t, options{app: true, data: data})
	if got, _ := name(t, address, ""); got != "Alex" {
		t.Errorf("signed in %q", got)
	}
	if got, _ := name(t, address, "sam@example.com"); got != "Sam" {
		t.Errorf("the header signed in %q", got)
	}
	req, err := http.NewRequestWithContext(t.Context(), http.MethodPost, address+"/mcp", strings.NewReader(
		`{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"2025-06-18","capabilities":{},"clientInfo":{"name":"test","version":"1"}}}`)) //nolint:misspell // the protocol's own spelling
	if err != nil {
		t.Fatal(err)
	}
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("Accept", "application/json, text/event-stream")
	resp, err := client.Do(req)
	if err != nil {
		t.Fatal(err)
	}
	_ = resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		t.Errorf("Claude got %d", resp.StatusCode)
	}
	stop()
	if _, err := os.Stat(filepath.Join(data, "nutrition.db")); err != nil {
		t.Fatal(err)
	}

	address, _ = start(t, options{app: true, data: data})
	if _, people := name(t, address, ""); people != 2 {
		t.Errorf("after a restart there are %d people", people)
	}
}

func TestWithoutAFolderTheAppModeLeavesNothingBehind(t *testing.T) {
	temporary := t.TempDir()
	t.Setenv("TMPDIR", temporary)
	address, stop := start(t, options{app: true})
	name(t, address, "")
	if left, err := os.ReadDir(temporary); err != nil || len(left) != 1 {
		t.Errorf("while it runs: %v, %v", left, err)
	}
	stop()
	if left, err := os.ReadDir(temporary); err != nil || len(left) != 0 {
		t.Errorf("after it stopped: %v, %v", left, err)
	}
}
