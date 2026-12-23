package server

import (
	"context"
	"log/slog"
	"testing"
	"testing/synctest"
	"time"

	"github.com/nzatsepina/nutrition/internal/planner"
	"github.com/nzatsepina/nutrition/internal/store"
)

func TestOpenScreensHearOfTheNewDayAtTheHouseholdsMidnight(t *testing.T) {
	t.Parallel()
	synctest.Test(t, func(t *testing.T) {
		db, err := store.Open(t.Context(), t.TempDir())
		if err != nil {
			t.Fatal(err)
		}
		defer func() { _ = db.Close() }()
		p := planner.New(db, time.Now)
		// The clock here starts at midnight UTC, which is half past ten in Adelaide.
		if _, err := p.Snapshot(planner.WithTimeZone(t.Context(), "Australia/Adelaide"), "alex@example.com"); err != nil {
			t.Fatal(err)
		}
		told, stop := p.Subscribe()
		defer stop()
		time.Sleep(30 * time.Second) // the app need not start on the minute

		ctx, cancel := context.WithCancel(t.Context())
		ended := make(chan struct{})
		go func() {
			defer close(ended)
			keepSettled(ctx, p.Settle, slog.New(slog.DiscardHandler))
		}()
		defer func() { cancel(); <-ended }()

		midnight := time.Date(2000, 1, 1, 13, 30, 0, 0, time.UTC)
		time.Sleep(time.Until(midnight) - time.Second)
		synctest.Wait()
		if len(told) != 0 {
			t.Fatal("told of a new day before it began")
		}
		time.Sleep(2 * time.Second)
		synctest.Wait()
		if len(told) != 1 {
			t.Error("not told of the new day")
		}
	})
}
