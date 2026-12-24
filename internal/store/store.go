// Package store holds the household's data in SQLite.
package store

import (
	"context"
	"database/sql"
	"errors"
	"fmt"
	"net/url"
	"os"
	"path/filepath"
	"time"

	_ "modernc.org/sqlite" // registers the "sqlite" driver
)

const file = "nutrition.db"

// Open opens the database in dir, creating both as needed, for their owner alone to read, and
// brings the schema up to date, keeping a copy of older data first. Every transaction takes the write
// lock as it begins.
//
// There is one connection, so while a transaction is open, a query made on the DB itself waits for it.
func Open(ctx context.Context, dir string) (*sql.DB, error) {
	path, err := prepare(dir)
	if err != nil {
		return nil, fmt.Errorf("cannot write to the data folder: %w", err)
	}
	// Settings live in the address, so a connection the pool replaces has them too.
	address := url.URL{Scheme: "file", Path: path, RawQuery: url.Values{
		"_pragma": {"foreign_keys(1)", "busy_timeout(5000)"},
		"_txlock": {"immediate"},
	}.Encode()}
	db, err := sql.Open("sqlite", address.String())
	if err != nil {
		return nil, fmt.Errorf("open the database: %w", err)
	}
	db.SetMaxOpenConns(1)
	if err := keepBeforeUpgrade(ctx, db, filepath.Join(filepath.Dir(path), "backups"), time.Now()); err != nil {
		return nil, errors.Join(
			fmt.Errorf("the copy before the upgrade failed, so the data is unchanged: %w", err), db.Close())
	}
	if err := migrate(ctx, db); err != nil {
		return nil, errors.Join(fmt.Errorf("prepare the database: %w", err), db.Close())
	}
	return db, nil
}

func prepare(dir string) (string, error) {
	dir, err := filepath.Abs(dir)
	if err != nil {
		return "", err
	}
	if err := os.MkdirAll(dir, 0o700); err != nil {
		return "", err
	}
	if err := os.Chmod(dir, 0o700); err != nil {
		return "", err
	}
	// SQLite writes its journal beside the database, which an existing database alone would not show.
	probe, err := os.CreateTemp(dir, ".write-*")
	if err != nil {
		return "", err
	}
	if err := errors.Join(probe.Close(), os.Remove(probe.Name())); err != nil {
		return "", err
	}
	// SQLite would create the file readable by all, and gives its journal the file's mode.
	path := filepath.Join(dir, file)
	f, err := os.OpenFile(path, os.O_CREATE|os.O_RDWR, 0o600)
	if err != nil {
		return "", err
	}
	return path, errors.Join(f.Chmod(0o600), f.Close())
}
