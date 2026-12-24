package planner

import (
	"context"
	"strings"
	"testing"
)

var (
	pngPicture  = []byte("\x89PNG\r\n\x1a\n-one")
	jpegPicture = []byte("\xff\xd8\xff\xe0-two")
	webpPicture = []byte("RIFF\x00\x00\x00\x00WEBPVP8 ")
)

func TestPictureIsSavedForTheCallerAndSeenByAnyMember(t *testing.T) {
	t.Parallel()
	f, alexID, _ := pair(t)
	ctx := context.Background()
	address := func() string {
		s := f.see(t, ctx, sam)
		if s.People[1].Picture != nil {
			t.Fatal("the other person got the picture")
		}
		if s.People[0].Picture == nil {
			return ""
		}
		return *s.People[0].Picture
	}
	seen := map[string]bool{"": true}
	for kind, data := range map[string][]byte{"image/png": pngPicture, "image/jpeg": jpegPicture, "image/webp": webpPicture} {
		before := f.see(t, ctx, sam).Revision
		if err := f.SavePicture(ctx, alex, data); err != nil {
			t.Fatal(kind, err)
		}
		at := address()
		if seen[at] || f.see(t, ctx, sam).Revision <= before {
			t.Fatalf("%s: the address %q or the revision did not change", kind, at)
		}
		seen[at] = true
		if strings.Contains(at, alexID) {
			t.Errorf("%s: the address %q gives away the person's id", kind, at)
		}
		got, bytes, err := f.Picture(ctx, sam, at[len("/api/picture/"):])
		if err != nil || got != kind || string(bytes) != string(data) {
			t.Errorf("%s: %q %q %v", kind, got, bytes, err)
		}
	}

	f.must(t, alex, "me.profile", `{"picture":null}`)
	if at := address(); at != "" {
		t.Errorf("after removal: %s", at)
	}
}

func TestPictureThatIsNoImageOrTooBigIsRefused(t *testing.T) {
	t.Parallel()
	f := newFixture(t)
	ctx := context.Background()
	big := func(n int) []byte { return append(append([]byte{}, pngPicture...), make([]byte, n-len(pngPicture))...) }
	for name, data := range map[string][]byte{
		"empty":   nil,
		"a page":  []byte("<html><script>alert(1)</script>"),
		"a gif":   []byte("GIF89a-"),
		"too big": big(2<<20 + 1),
	} {
		if err := f.SavePicture(ctx, alex, data); code(err) != Invalid {
			t.Errorf("%s: %v", name, err)
		}
	}
	if err := f.SavePicture(ctx, alex, big(2<<20)); err != nil {
		t.Errorf("at the limit: %v", err)
	}
	if _, _, err := f.Picture(ctx, alex, "nothing"); code(err) != NotFound {
		t.Errorf("an unknown picture: %v", err)
	}
}
