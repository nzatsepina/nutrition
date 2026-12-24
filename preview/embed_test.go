package preview

import (
	"strings"
	"testing"

	"github.com/nzatsepina/nutrition/app"
)

func TestPageIsTheShippedOneOnTheInventedData(t *testing.T) {
	shipped, err := app.Files.ReadFile("index.html")
	if err != nil {
		t.Fatal(err)
	}
	ours, err := Files.ReadFile("index.html")
	if err != nil {
		t.Fatal(err)
	}
	want := strings.NewReplacer(`href="css/`, `href="../app/css/`, `src="js/main.js"`, `src="../preview/main.js"`).Replace(string(shipped))
	if string(ours) != want {
		t.Errorf("index.html differs from app/index.html in more than where it loads from; want:\n%s", want)
	}
}
