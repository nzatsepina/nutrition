package planner

import (
	"context"
	"crypto/rand"
	"database/sql"
	"errors"
	"net/http"
)

const (
	pictureAddress = "/api/picture/" // followed by the picture's id
	largestPicture = 2 << 20
)

// SavePicture makes data the picture of the person signed in: PNG, JPEG or WebP of 2 MB at most.
func (p *Planner) SavePicture(ctx context.Context, email string, data []byte) error {
	// The type is what the bytes say, never what the sender says.
	kind := http.DetectContentType(data)
	known := kind == "image/png" || kind == "image/jpeg" || kind == "image/webp"
	if !known || len(data) > largestPicture {
		return refuse(Invalid)
	}
	_, err := p.signedIn(ctx, email, func(t *transaction) (bool, error) {
		// A new id each time, so a browser does not go on showing the old picture.
		_, err := t.ExecContext(ctx, `INSERT INTO picture (person_id, id, type, bytes) VALUES (?, ?, ?, ?)
			ON CONFLICT (person_id) DO UPDATE SET id = excluded.id, type = excluded.type, bytes = excluded.bytes`,
			t.actor.id, rand.Text(), kind, data)
		return true, err
	})
	return err
}

// Picture gives the picture with this id to any member.
func (p *Planner) Picture(ctx context.Context, email, id string) (contentType string, data []byte, err error) {
	_, err = p.signedIn(ctx, email, func(t *transaction) (bool, error) {
		err := t.QueryRowContext(ctx, "SELECT type, bytes FROM picture WHERE id = ?", id).Scan(&contentType, &data)
		if errors.Is(err, sql.ErrNoRows) {
			return false, refuse(NotFound)
		}
		return false, err
	})
	if err != nil {
		return "", nil, err
	}
	return contentType, data, nil
}
