package store

import (
	"context"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"testing"
	"time"
)

// Tests here replace the package's migrations, so none of them runs in parallel.
func useMigrations(t *testing.T, steps ...string) {
	t.Helper()
	before := migrations
	t.Cleanup(func() { migrations = before })
	migrations = steps
}

const (
	firstStep  = "CREATE TABLE note (text TEXT)"
	secondStep = "DELETE FROM note" // what it loses is only in the copy
)

// oldData leaves dir holding a closed database one step behind, with secondStep waiting.
func oldData(t *testing.T, dir string) {
	t.Helper()
	useMigrations(t, firstStep)
	db, err := Open(context.Background(), dir)
	if err != nil {
		t.Fatal(err)
	}
	run(t, db, "INSERT INTO note VALUES ('soup')")
	if err := db.Close(); err != nil {
		t.Fatal(err)
	}
	migrations = []string{firstStep, secondStep}
}

func state(t *testing.T, path string) (version, notes int) {
	t.Helper()
	db := openData(t, path)
	var check string
	for query, into := range map[string]any{
		"PRAGMA user_version": &version, "SELECT count(*) FROM note": &notes, "PRAGMA integrity_check": &check,
	} {
		if err := db.QueryRow(query).Scan(into); err != nil {
			t.Fatal(err)
		}
	}
	if check != "ok" {
		t.Fatalf("integrity check of %s: %s", path, check)
	}
	return version, notes
}

func openAndClose(t *testing.T, dir string) {
	t.Helper()
	db, err := Open(context.Background(), dir)
	if err != nil {
		t.Fatal(err)
	}
	if err := db.Close(); err != nil {
		t.Fatal(err)
	}
}

func TestUpgradeKeepsACopyOfTheDataFromBeforeIt(t *testing.T) {
	dir := t.TempDir()
	oldData(t, dir)
	openAndClose(t, dir)

	folder := filepath.Join(dir, "backups")
	names := files(t, folder)
	if len(names) != 1 || !strings.HasPrefix(names[0], "before-upgrade-from-1-") {
		t.Fatalf("backups hold %v", names)
	}
	copied := filepath.Join(folder, names[0])
	if version, notes := state(t, copied); version != 1 || notes != 1 {
		t.Errorf("the copy is at version %d with %d notes, want 1 and 1", version, notes)
	}
	if version, notes := state(t, filepath.Join(dir, file)); version != 2 || notes != 0 {
		t.Errorf("the upgraded data is at version %d with %d notes, want 2 and 0", version, notes)
	}
	if got := mode(t, folder); got != 0o700 {
		t.Errorf("folder mode %o", got)
	}
	if got := mode(t, copied); got != 0o600 {
		t.Errorf("copy mode %o", got)
	}
}

func TestNoUpgradeNoCopy(t *testing.T) {
	useMigrations(t, firstStep)
	dir := t.TempDir()
	openAndClose(t, dir) // new
	openAndClose(t, dir) // current
	useMigrations(t)     // the data is now newer than the app
	if db, err := Open(context.Background(), dir); err == nil {
		_ = db.Close()
		t.Fatal("newer data was opened")
	}
	if _, err := os.Stat(filepath.Join(dir, "backups")); !os.IsNotExist(err) {
		t.Errorf("a backups folder was made: %v", err)
	}
}

func TestUpgradeDoesNotRunWhenItsCopyFails(t *testing.T) {
	for name, block := range map[string]func(t *testing.T, folder string){
		"the backups folder cannot be made": write,
		// The copy is written and only then cannot take its name.
		"the copy cannot be named": func(t *testing.T, folder string) {
			for days := -1; days <= 1; days++ {
				day := time.Now().UTC().AddDate(0, 0, days).Format(time.DateOnly)
				taken := filepath.Join(folder, "before-upgrade-from-1-"+day+".db")
				if err := os.MkdirAll(filepath.Join(taken, "in the way"), 0o700); err != nil {
					t.Fatal(err)
				}
			}
		},
	} {
		t.Run(name, func(t *testing.T) {
			dir := t.TempDir()
			oldData(t, dir)
			folder := filepath.Join(dir, "backups")
			block(t, folder)

			db, err := Open(context.Background(), dir)
			if err == nil {
				_ = db.Close()
				t.Fatal("the upgrade ran without a copy")
			}
			if !strings.Contains(err.Error(), "unchanged") {
				t.Errorf("the error does not say the data is unchanged: %v", err)
			}
			if version, notes := state(t, filepath.Join(dir, file)); version != 1 || notes != 1 {
				t.Errorf("the data is at version %d with %d notes, want 1 and 1", version, notes)
			}
			if info, err := os.Stat(folder); err == nil && info.IsDir() &&
				slices.ContainsFunc(files(t, folder), func(n string) bool { return strings.HasSuffix(n, ".tmp") }) {
				t.Errorf("a temporary file was left: %v", files(t, folder))
			}
		})
	}
}

func TestUpgradeCopySurvivesTheDailyCleanUp(t *testing.T) {
	dir := t.TempDir()
	oldData(t, dir)
	db, err := Open(context.Background(), dir)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = db.Close() })
	folder := filepath.Join(dir, "backups")
	kept := files(t, folder)
	if len(kept) != 1 {
		t.Fatalf("backups hold %v", kept)
	}
	now := time.Date(2030, 3, 20, 12, 0, 0, 0, time.UTC)
	for days := 1; days <= backupsKept+2; days++ {
		write(t, filepath.Join(folder, now.AddDate(0, 0, -days).Format(backupName)))
	}
	if err := copyDay(context.Background(), db, folder, now); err != nil {
		t.Fatal(err)
	}
	names := files(t, folder)
	if !slices.Contains(names, kept[0]) || !slices.Contains(names, now.Format(backupName)) || len(names) != backupsKept+1 {
		t.Errorf("backups hold %v", names)
	}
}
