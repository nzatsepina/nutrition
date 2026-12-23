package app

import (
	"io/fs"
	"regexp"
	"testing"
)

// People, dishes and stock of the development preview.
var invented = regexp.MustCompile(`\bAlex\b|\balex\b|\bSam\b|\bsam\b|example\.com|porridge|[Ss]yrniki|[Pp]elmeni|[Pp]lov\b|Borscht|borscht|k-milk|Multivitamin`)

func TestShippedPageHoldsNoInventedData(t *testing.T) {
	err := fs.WalkDir(Files, ".", func(path string, entry fs.DirEntry, err error) error {
		if err != nil || entry.IsDir() {
			return err
		}
		text, err := Files.ReadFile(path)
		if err != nil {
			return err
		}
		if found := invented.Find(text); found != nil {
			t.Errorf("%s holds %q", path, found)
		}
		return nil
	})
	if err != nil {
		t.Fatal(err)
	}
}
