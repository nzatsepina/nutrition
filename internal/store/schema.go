package store

import (
	"context"
	"database/sql"
	"errors"
	"fmt"
)

// migrations take an empty database to the current schema, one version each. One that has been
// released is never edited: a change is a new entry.
//
// Ids are opaque text, dates 2006-01-02, instants UTC in one fixed width, so both compare as text.
var migrations = []string{`
CREATE TABLE household (
	one             INTEGER PRIMARY KEY CHECK (one = 1),
	revision        INTEGER NOT NULL DEFAULT 0,
	settled_through TEXT NOT NULL DEFAULT '', -- empty until the first person joins
	time_zone       TEXT NOT NULL DEFAULT ''  -- empty until known
);
INSERT INTO household (one) VALUES (1);

CREATE TABLE person (
	id         TEXT PRIMARY KEY,
	email      TEXT NOT NULL UNIQUE CHECK (email = lower(email)),
	name       TEXT NOT NULL,
	role       TEXT NOT NULL CHECK (role IN ('admin', 'member')),
	joined_at  TEXT NOT NULL,
	time_zone  TEXT NOT NULL DEFAULT '',
	appearance TEXT NOT NULL DEFAULT 'system' CHECK (appearance IN ('system', 'light', 'dark')),
	week_start TEXT NOT NULL DEFAULT 'monday' CHECK (week_start IN ('monday', 'sunday')),
	kcal       INTEGER, -- the targets in force
	protein    INTEGER,
	fibre      INTEGER
);

CREATE TABLE picture (
	person_id TEXT PRIMARY KEY REFERENCES person (id),
	id        TEXT NOT NULL UNIQUE, -- goes into the address, which the person's id must not
	type      TEXT NOT NULL CHECK (type IN ('image/png', 'image/jpeg', 'image/webp')),
	bytes     BLOB NOT NULL
);

CREATE TABLE body (
	person_id        TEXT PRIMARY KEY REFERENCES person (id),
	sex              TEXT CHECK (sex IN ('female', 'male')),
	age              INTEGER,
	height_cm        REAL,
	weight_kg        REAL,
	activity         INTEGER CHECK (activity BETWEEN 0 AND 4),
	aim              TEXT CHECK (aim IN ('lose', 'maintain', 'gain')),
	pace             REAL,
	override_kcal    INTEGER,
	override_protein INTEGER,
	override_fibre   INTEGER
);

CREATE TABLE dish (
	id          TEXT PRIMARY KEY,
	name        TEXT NOT NULL,
	one_line    TEXT NOT NULL DEFAULT '',
	serves      INTEGER CHECK (serves > 0),
	cook_min    INTEGER CHECK (cook_min >= 0),
	kcal        REAL,
	protein     REAL,
	fibre       REAL,
	fat         REAL,
	carb        REAL,
	estimated   INTEGER NOT NULL DEFAULT 0 CHECK (estimated IN (0, 1)),
	vitamins    TEXT NOT NULL DEFAULT '{}',
	ingredients TEXT NOT NULL DEFAULT '[]',
	steps       TEXT NOT NULL DEFAULT '[]',
	suits       TEXT NOT NULL DEFAULT '[]',
	removed_at  TEXT,
	-- Whoever typed a dish in knows it; estimated cannot say this, as an edit clears it.
	added_by_claude INTEGER NOT NULL DEFAULT 0 CHECK (added_by_claude IN (0, 1))
);

CREATE TABLE meal (
	date    TEXT NOT NULL,
	slot    TEXT NOT NULL CHECK (slot IN ('breakfast', 'main', 'other')),
	dish_id TEXT NOT NULL REFERENCES dish (id),
	PRIMARY KEY (date, slot)
);
CREATE INDEX meal_dish ON meal (dish_id, date);

CREATE TABLE taste (
	person_id TEXT NOT NULL REFERENCES person (id),
	dish_id   TEXT NOT NULL REFERENCES dish (id),
	mark      TEXT NOT NULL CHECK (mark IN ('love', 'fine', 'never')),
	PRIMARY KEY (person_id, dish_id)
);

CREATE TABLE supplement (
	id         TEXT PRIMARY KEY,
	name       TEXT NOT NULL,
	serving    TEXT NOT NULL,
	per_day    REAL NOT NULL CHECK (per_day > 0),
	colour     INTEGER NOT NULL,
	amounts    TEXT NOT NULL DEFAULT '{}',
	takers     TEXT NOT NULL DEFAULT '[]',
	removed_at TEXT
);

CREATE TABLE kitchen (
	id          TEXT PRIMARY KEY,
	name        TEXT NOT NULL,
	place       TEXT NOT NULL CHECK (place IN ('fridge', 'freezer', 'pantry')),
	use_soon    INTEGER NOT NULL DEFAULT 0 CHECK (use_soon IN (0, 1)),
	kind        TEXT NOT NULL CHECK (kind IN ('count', 'level')),
	amount      INTEGER CHECK (amount >= 0), -- thousandths of g, ml, a piece or the unit
	unit        TEXT NOT NULL DEFAULT '',    -- as typed
	level       TEXT CHECK (level IN ('none', 'almost-none', 'little', 'some', 'plenty')), -- as a person set it
	bought      INTEGER NOT NULL DEFAULT 0,  -- of the amount, what ticks put there since a person last typed it
	ticked_rows TEXT NOT NULL DEFAULT '',    -- what ticks bought, a line for each row: its key, what is left in thousandths and how many ticks bought all it asked, with tabs between
	by_tick     INTEGER NOT NULL DEFAULT 0 CHECK (by_tick IN (0, 1)), -- made by a tick and not edited since
	removed_at  TEXT,
	CHECK ((kind = 'count' AND amount IS NOT NULL AND level IS NULL AND ticked_rows = '' AND bought BETWEEN 0 AND amount)
		OR (kind = 'level' AND level IS NOT NULL AND amount IS NULL AND bought = 0))
);

-- What a person put on the list. What was bought of it is no longer in it.
CREATE TABLE added_item (
	row_key TEXT PRIMARY KEY,
	name    TEXT NOT NULL,
	unit    TEXT, -- as typed; null for an amount without a number
	words   TEXT NOT NULL DEFAULT '', -- the amount, when it has no number
	to_buy  INTEGER NOT NULL CHECK (to_buy >= 0) -- thousandths; without a number, 1 while wanted
);

CREATE TABLE list_choice (
	name_key TEXT PRIMARY KEY,
	list     TEXT NOT NULL CHECK (list IN ('market', 'delivery', 'topup'))
);

-- One tick. A row may have several open at once. Only the list is ever changed afterwards.
CREATE TABLE purchase (
	id            INTEGER PRIMARY KEY AUTOINCREMENT,
	row_key       TEXT NOT NULL,
	name          TEXT NOT NULL, -- the row is still shown when nothing needs it any more
	amount        INTEGER, -- thousandths; null without a number, as is the unit
	unit          TEXT,
	words         TEXT NOT NULL DEFAULT '', -- the amount, when it has no number
	list          TEXT NOT NULL CHECK (list IN ('market', 'delivery', 'topup')),
	last_needed   TEXT NOT NULL,
	ticked_on     TEXT NOT NULL,
	to_added      INTEGER NOT NULL, -- what of it was bought for the added item, counted as its to_buy
	kitchen_id    TEXT NOT NULL, -- the item may be gone
	kitchen_added INTEGER, -- thousandths added to a counted item; null for one kept by level
	ticked_row    INTEGER NOT NULL CHECK (ticked_row IN (0, 1)), -- bought all the row asked, into an item kept by level
	made_item     INTEGER NOT NULL CHECK (made_item IN (0, 1))
);

CREATE TABLE command (
	id TEXT PRIMARY KEY,
	at TEXT NOT NULL
);
CREATE INDEX command_at ON command (at);
`, `
-- What each person ate, seen by them only. A meal's id is its date and slot; an extra has no slot.
CREATE TABLE eaten (
	person_id TEXT NOT NULL REFERENCES person (id),
	id        TEXT NOT NULL,
	date      TEXT NOT NULL,
	slot      TEXT CHECK (slot IN ('breakfast', 'main', 'other')),
	mark      TEXT NOT NULL,
	state     TEXT NOT NULL CHECK (state IN ('eaten', 'skipped')),
	dish_id   TEXT REFERENCES dish (id), -- null for food typed in
	name      TEXT NOT NULL,
	portion   REAL NOT NULL,
	food      TEXT NOT NULL, -- one portion as recorded, so no later edit of a dish reaches it
	planned   TEXT NOT NULL, -- what the plan had then
	PRIMARY KEY (person_id, id)
);
CREATE UNIQUE INDEX eaten_slot ON eaten (person_id, date, slot) WHERE slot IS NOT NULL;
CREATE INDEX eaten_day ON eaten (person_id, date);
`}

func migrate(ctx context.Context, db *sql.DB) error {
	tx, err := db.BeginTx(ctx, nil)
	if err != nil {
		return err
	}
	defer tx.Rollback() //nolint:errcheck // does nothing once committed

	var version int
	if err := tx.QueryRowContext(ctx, "PRAGMA user_version").Scan(&version); err != nil {
		return err
	}
	if version > len(migrations) {
		return errors.New("the data was written by a newer version of this app")
	}
	for _, step := range migrations[version:] {
		if _, err := tx.ExecContext(ctx, step); err != nil {
			return err
		}
	}
	// A pragma takes no parameter; this is a number of our own.
	if _, err := tx.ExecContext(ctx, fmt.Sprintf("PRAGMA user_version = %d", len(migrations))); err != nil {
		return err
	}
	return tx.Commit()
}
