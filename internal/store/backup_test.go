package store

import (
	"context"
	"database/sql"
	"log/slog"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"testing"
	"testing/synctest"
	"time"
)

// Inside a synctest bubble the clock starts at midnight UTC on 1 January 2000.
const firstCopy = "nutrition-2000-01-01.db"

func openData(t *testing.T, path string) *sql.DB {
	t.Helper()
	db, err := sql.Open("sqlite", path+"?_pragma=journal_mode(WAL)")
	if err != nil {
		t.Fatal(err)
	}
	db.SetMaxOpenConns(1)
	t.Cleanup(func() { _ = db.Close() })
	return db
}

func run(t *testing.T, db *sql.DB, query string) {
	t.Helper()
	if _, err := db.Exec(query); err != nil {
		t.Fatal(err)
	}
}

func dinner(t *testing.T, path string) (name string) {
	t.Helper()
	db := openData(t, path)
	if err := db.QueryRow("SELECT name FROM dish").Scan(&name); err != nil {
		t.Fatal(err)
	}
	return name
}

func dataWithDinner(t *testing.T, dir string) *sql.DB {
	t.Helper()
	db := openData(t, filepath.Join(dir, "data.db"))
	run(t, db, "CREATE TABLE dish (name TEXT)")
	run(t, db, "INSERT INTO dish VALUES ('soup')")
	return db
}

// keep starts KeepBackups and returns once it is waiting for its next turn.
func keep(t *testing.T, db *sql.DB, dir string, now func() time.Time, log *slog.Logger) (stop func()) {
	t.Helper()
	ctx, cancel := context.WithCancel(t.Context())
	done := make(chan struct{})
	go func() {
		defer close(done)
		KeepBackups(ctx, db, dir, now, log)
	}()
	synctest.Wait()
	return func() {
		cancel()
		<-done
	}
}

func files(t *testing.T, dir string) (names []string) {
	t.Helper()
	entries, err := os.ReadDir(dir)
	if err != nil {
		t.Fatal(err)
	}
	for _, e := range entries {
		names = append(names, e.Name())
	}
	return names
}

func mode(t *testing.T, path string) os.FileMode {
	t.Helper()
	info, err := os.Stat(path)
	if err != nil {
		t.Fatal(err)
	}
	return info.Mode().Perm()
}

func write(t *testing.T, path string) {
	t.Helper()
	if err := os.WriteFile(path, []byte("x"), 0o600); err != nil {
		t.Fatal(err)
	}
}

var quiet = slog.New(slog.DiscardHandler)

func TestBackupAtStartIsReadableByTheOwnerOnly(t *testing.T) {
	synctest.Test(t, func(t *testing.T) {
		dir := t.TempDir()
		defer keep(t, dataWithDinner(t, dir), dir, time.Now, quiet)()

		copies := filepath.Join(dir, "backups")
		if got := files(t, copies); !slices.Equal(got, []string{firstCopy}) {
			t.Fatalf("backups holds %v", got)
		}
		if got := mode(t, copies); got != 0o700 {
			t.Errorf("folder mode %o", got)
		}
		if got := mode(t, filepath.Join(copies, firstCopy)); got != 0o600 {
			t.Errorf("copy mode %o", got)
		}
	})
}

func TestBackupIsNamedByTheUTCDate(t *testing.T) {
	synctest.Test(t, func(t *testing.T) {
		dir := t.TempDir()
		// 09:00 on 2 January there is 19:00 on 1 January in UTC.
		zone := time.FixedZone("east", 14*60*60)
		now := func() time.Time { return time.Now().Add(19 * time.Hour).In(zone) }
		defer keep(t, dataWithDinner(t, dir), dir, now, quiet)()

		if got := files(t, filepath.Join(dir, "backups")); !slices.Equal(got, []string{firstCopy}) {
			t.Fatalf("backups holds %v", got)
		}
	})
}

func TestBackupRestoredByReplacingTheDatabaseFile(t *testing.T) {
	synctest.Test(t, func(t *testing.T) {
		dir := t.TempDir()
		db := dataWithDinner(t, dir)
		keep(t, db, dir, time.Now, quiet)()
		run(t, db, "UPDATE dish SET name = 'stew'")
		if err := db.Close(); err != nil {
			t.Fatal(err)
		}

		data := filepath.Join(dir, "data.db")
		saved, err := os.ReadFile(filepath.Join(dir, "backups", firstCopy))
		if err != nil {
			t.Fatal(err)
		}
		for _, side := range []string{"-wal", "-shm"} {
			if err := os.Remove(data + side); err != nil && !os.IsNotExist(err) {
				t.Fatal(err)
			}
		}
		if err := os.WriteFile(data, saved, 0o600); err != nil {
			t.Fatal(err)
		}

		if got := dinner(t, data); got != "soup" {
			t.Fatalf("restored data says %q", got)
		}
	})
}

func TestBackupOfTheDayIsNotMadeAgainAfterARestart(t *testing.T) {
	synctest.Test(t, func(t *testing.T) {
		dir := t.TempDir()
		db := dataWithDinner(t, dir)
		keep(t, db, dir, time.Now, quiet)()
		run(t, db, "UPDATE dish SET name = 'stew'")
		keep(t, db, dir, time.Now, quiet)()

		if got := dinner(t, filepath.Join(dir, "backups", firstCopy)); got != "soup" {
			t.Fatalf("the day's copy now says %q", got)
		}
	})
}

func TestBackupDailyKeepsTheNewest14AndNoOtherFileIsDeleted(t *testing.T) {
	synctest.Test(t, func(t *testing.T) {
		dir := t.TempDir()
		copies := filepath.Join(dir, "backups")
		if err := os.MkdirAll(filepath.Join(copies, "nutrition-1999-01-01.db"), 0o700); err != nil {
			t.Fatal(err)
		}
		others := []string{"notes.txt", "1999-01-02.db", "nutrition-1999-01-03.db.bak", "nutrition-before.db"}
		for _, name := range others {
			write(t, filepath.Join(copies, name))
		}
		defer keep(t, dataWithDinner(t, dir), dir, time.Now, quiet)()

		time.Sleep(19 * 24 * time.Hour)
		synctest.Wait()

		want := append([]string{"nutrition-1999-01-01.db"}, others...)
		for day := 7; day <= 20; day++ {
			want = append(want, time.Date(2000, 1, day, 0, 0, 0, 0, time.UTC).Format("nutrition-2006-01-02.db"))
		}
		slices.Sort(want)
		if got := files(t, copies); !slices.Equal(got, want) {
			t.Fatalf("backups holds %v", got)
		}
	})
}

func TestBackupThatFailsIsLoggedAndTriedAgainWithinTheHour(t *testing.T) {
	synctest.Test(t, func(t *testing.T) {
		dir := t.TempDir()
		copies := filepath.Join(dir, "backups")
		write(t, copies) // a file where the folder belongs
		var logged strings.Builder
		log := slog.New(slog.NewTextHandler(&logged, nil))
		defer keep(t, dataWithDinner(t, dir), dir, time.Now, log)()

		if !strings.Contains(logged.String(), "level=ERROR") {
			t.Fatalf("logged %q", logged.String())
		}
		if err := os.Remove(copies); err != nil {
			t.Fatal(err)
		}
		time.Sleep(time.Hour)
		synctest.Wait()

		if got := files(t, copies); !slices.Equal(got, []string{firstCopy}) {
			t.Fatalf("backups holds %v", got)
		}
	})
}

func TestBackupThatFailsLeavesNoFileBehind(t *testing.T) {
	synctest.Test(t, func(t *testing.T) {
		dir := t.TempDir()
		db := dataWithDinner(t, dir)
		if err := db.Close(); err != nil {
			t.Fatal(err)
		}
		defer keep(t, db, dir, time.Now, quiet)()

		if got := files(t, filepath.Join(dir, "backups")); len(got) != 0 {
			t.Fatalf("backups holds %v", got)
		}
	})
}

func TestBackupReplacesAHalfCopyLeftByACrash(t *testing.T) {
	synctest.Test(t, func(t *testing.T) {
		dir := t.TempDir()
		copies := filepath.Join(dir, "backups")
		if err := os.Mkdir(copies, 0o700); err != nil {
			t.Fatal(err)
		}
		write(t, filepath.Join(copies, "unfinished.tmp"))
		defer keep(t, dataWithDinner(t, dir), dir, time.Now, quiet)()

		if got := files(t, copies); !slices.Equal(got, []string{firstCopy}) {
			t.Fatalf("backups holds %v", got)
		}
		if got := dinner(t, filepath.Join(copies, firstCopy)); got != "soup" {
			t.Fatalf("copy says %q", got)
		}
	})
}
