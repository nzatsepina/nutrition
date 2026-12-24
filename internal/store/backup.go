package store

import (
	"context"
	"database/sql"
	"errors"
	"fmt"
	"io/fs"
	"log/slog"
	"os"
	"path/filepath"
	"time"
)

const (
	backupName  = "nutrition-2006-01-02.db"
	backupsKept = 14
)

// KeepBackups copies the database into dir/backups once for each UTC day and
// keeps the newest 14 copies. It returns when ctx ends.
func KeepBackups(ctx context.Context, db *sql.DB, dir string, now func() time.Time, log *slog.Logger) {
	folder := filepath.Join(dir, "backups")
	// Looking every hour also covers a failed copy and a machine that slept through midnight.
	every := time.NewTicker(time.Hour)
	defer every.Stop()
	for {
		if err := copyDay(ctx, db, folder, now()); err != nil && ctx.Err() == nil {
			log.Error("backup failed", "err", err)
		}
		select {
		case <-ctx.Done():
			return
		case <-every.C:
		}
	}
}

// copyDay makes the copy for now's date, unless there is one already.
func copyDay(ctx context.Context, db *sql.DB, folder string, now time.Time) error {
	target := filepath.Join(folder, now.UTC().Format(backupName))
	if _, err := os.Stat(target); !errors.Is(err, fs.ErrNotExist) {
		return err
	}
	if err := copyTo(ctx, db, target); err != nil {
		return err
	}
	return dropOld(folder)
}

// keepBeforeUpgrade copies data that migrate is about to change. No clean-up removes the copy.
func keepBeforeUpgrade(ctx context.Context, db *sql.DB, folder string, now time.Time) error {
	var version int
	if err := db.QueryRowContext(ctx, "PRAGMA user_version").Scan(&version); err != nil {
		return err
	}
	// Nothing to keep of a new database; migrate refuses a newer one.
	if version == 0 || version >= len(migrations) {
		return nil
	}
	name := fmt.Sprintf("before-upgrade-from-%d-%s.db", version, now.UTC().Format(time.DateOnly))
	if err := copyTo(ctx, db, filepath.Join(folder, name)); err != nil {
		return fmt.Errorf("the copy before the upgrade failed, so the data is unchanged: %w", err)
	}
	return nil
}

// copyTo puts a copy of the database at target, whole or not at all.
func copyTo(ctx context.Context, db *sql.DB, target string) error {
	folder := filepath.Dir(target)
	if err := os.MkdirAll(folder, 0o700); err != nil {
		return err
	}
	unfinished := filepath.Join(folder, "unfinished.tmp")
	if err := os.Remove(unfinished); err != nil && !errors.Is(err, fs.ErrNotExist) {
		return err
	}
	if err := copyInto(ctx, db, unfinished); err != nil {
		return errors.Join(err, os.Remove(unfinished))
	}
	if err := os.Rename(unfinished, target); err != nil {
		return errors.Join(err, os.Remove(unfinished))
	}
	return syncPath(folder)
}

func copyInto(ctx context.Context, db *sql.DB, path string) error {
	// SQLite fills an empty file and leaves its mode, where one it creates itself is readable by all.
	if err := os.WriteFile(path, nil, 0o600); err != nil {
		return err
	}
	if _, err := db.ExecContext(ctx, "VACUUM INTO ?", path); err != nil {
		return err
	}
	// The data must be on disk before the copy gets the name that says it is whole.
	return syncPath(path)
}

func syncPath(path string) error {
	f, err := os.Open(path)
	if err != nil {
		return err
	}
	return errors.Join(f.Sync(), f.Close())
}

func dropOld(folder string) error {
	entries, err := os.ReadDir(folder)
	if err != nil {
		return err
	}
	var copies []string // ReadDir sorts by name, so the oldest comes first
	for _, e := range entries {
		if _, err := time.Parse(backupName, e.Name()); err == nil && e.Type().IsRegular() {
			copies = append(copies, e.Name())
		}
	}
	var failed error
	for _, name := range copies[:max(0, len(copies)-backupsKept)] {
		failed = errors.Join(failed, os.Remove(filepath.Join(folder, name)))
	}
	return failed
}
