package store

import (
	"context"
	"database/sql"
	"io/fs"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func openStore(t *testing.T, dir string) *sql.DB {
	t.Helper()
	db, err := Open(context.Background(), dir)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = db.Close() })
	return db
}

func permOf(t *testing.T, path string) fs.FileMode {
	t.Helper()
	info, err := os.Stat(path)
	if err != nil {
		t.Fatal(err)
	}
	return info.Mode().Perm()
}

func TestOpenKeepsTheDataForItsOwnerAlone(t *testing.T) {
	t.Parallel()
	dir := filepath.Join(t.TempDir(), "data ?#%")
	if err := os.Mkdir(dir, 0o755); err != nil {
		t.Fatal(err)
	}
	db := openStore(t, dir)
	// The journal exists only while a change is being written.
	tx, err := db.Begin()
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = tx.Rollback() }()
	if _, err := tx.Exec("UPDATE household SET revision = 1"); err != nil {
		t.Fatal(err)
	}

	if got := permOf(t, dir); got != 0o700 {
		t.Errorf("folder mode %o", got)
	}
	for _, name := range []string{"nutrition.db", "nutrition.db-journal"} {
		if got := permOf(t, filepath.Join(dir, name)); got != 0o600 {
			t.Errorf("%s mode %o", name, got)
		}
	}
}

func TestOpenAgainKeepsWhatWasSaved(t *testing.T) {
	t.Parallel()
	dir := t.TempDir()
	db := openStore(t, dir)
	if _, err := db.Exec("UPDATE household SET revision = 7"); err != nil {
		t.Fatal(err)
	}
	if err := db.Close(); err != nil {
		t.Fatal(err)
	}

	var revision int
	if err := openStore(t, dir).QueryRow("SELECT revision FROM household").Scan(&revision); err != nil {
		t.Fatal(err)
	}
	if revision != 7 {
		t.Errorf("revision %d", revision)
	}
}

func TestOpenSaysWhenTheFolderCannotBeWritten(t *testing.T) {
	t.Parallel()
	notAFolder := filepath.Join(t.TempDir(), "file")
	if err := os.WriteFile(notAFolder, nil, 0o600); err != nil {
		t.Fatal(err)
	}
	_, err := Open(context.Background(), notAFolder)
	if err == nil || !strings.Contains(err.Error(), "data folder") {
		t.Errorf("got %v", err)
	}
}

func TestOpenEnforcesForeignKeys(t *testing.T) {
	t.Parallel()
	_, err := openStore(t, t.TempDir()).Exec("INSERT INTO meal (date, slot, dish_id) VALUES ('2030-03-13', 'main', 'none')")
	if err == nil {
		t.Error("a meal of no dish was accepted")
	}
}

// A transaction that only reads first and writes later could lose to another writer half way.
func TestOpenTakesTheWriteLockAsATransactionBegins(t *testing.T) {
	t.Parallel()
	dir := t.TempDir()
	db := openStore(t, dir)
	other, err := sql.Open("sqlite", filepath.Join(dir, "nutrition.db"))
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = other.Close() })

	tx, err := db.Begin()
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = tx.Rollback() }()

	if _, err := other.Exec("BEGIN IMMEDIATE"); err == nil {
		t.Error("another writer could begin")
	}
}

func TestSchemaHasEveryTable(t *testing.T) {
	t.Parallel()
	db := openStore(t, t.TempDir())
	for _, table := range []string{
		"household", "person", "picture", "body", "dish", "meal", "taste", "supplement",
		"kitchen", "added_item", "list_choice", "purchase", "command",
	} {
		var n int
		if err := db.QueryRow("SELECT count(*) FROM sqlite_schema WHERE type = 'table' AND name = ?", table).Scan(&n); err != nil {
			t.Fatal(err)
		}
		if n != 1 {
			t.Errorf("no table %s", table)
		}
	}
}

func TestSchemaFromANewerVersionIsRefused(t *testing.T) {
	t.Parallel()
	dir := t.TempDir()
	db := openStore(t, dir)
	if _, err := db.Exec("PRAGMA user_version = 99"); err != nil {
		t.Fatal(err)
	}
	if err := db.Close(); err != nil {
		t.Fatal(err)
	}
	if _, err := Open(context.Background(), dir); err == nil {
		t.Error("opened")
	}
}
