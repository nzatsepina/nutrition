// Package config reads the settings of the installation and refuses to go on without all of them.
package config

import (
	"errors"
	"fmt"
	"os"
	"regexp"

	"github.com/nzatsepina/nutrition/internal/access"
)

var (
	teamForm     = regexp.MustCompile(`^([a-z0-9-]+\.)+cloudflareaccess\.com$`)
	audienceForm = regexp.MustCompile(`^[0-9a-f]{64}$`)
)

type Config struct {
	Team      string // the Access team's host
	Audiences map[access.Part]string
}

// Load gives an error that names everything missing or wrong, one to a line, and never a value.
func Load() (Config, error) { return load(os.Getenv) }

func load(getenv func(string) string) (Config, error) {
	var problems []error
	read := func(name string, form *regexp.Regexp, want string) string {
		value := getenv(name)
		switch {
		case value == "":
			problems = append(problems, fmt.Errorf("%s is missing: it must be %s", name, want))
		case !form.MatchString(value):
			problems = append(problems, fmt.Errorf("%s is wrong: it must be %s", name, want))
		}
		return value
	}
	c := Config{
		Team: read("NUTRITION_ACCESS_TEAM", teamForm, "the Access team's host, such as example.cloudflareaccess.com"),
		Audiences: map[access.Part]string{
			access.Site: read("NUTRITION_AUDIENCE_SITE", audienceForm, "the audience tag of the Access application, 64 characters from 0-9 and a-f"),
		},
	}
	if len(problems) > 0 {
		return Config{}, errors.Join(problems...)
	}
	return c, nil
}
