// Package config reads the settings of the installation and refuses to go on without those it needs.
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
	if getenv("NUTRITION_AUDIENCE_MCP") != "" {
		mcp := read("NUTRITION_AUDIENCE_MCP", audienceForm, "the audience tag of the Access application for /mcp, 64 characters from 0-9 and a-f")
		if mcp == c.Audiences[access.Site] {
			problems = append(problems, errors.New("NUTRITION_AUDIENCE_MCP is the same as NUTRITION_AUDIENCE_SITE: /mcp needs an Access application of its own"))
		}
		c.Audiences[access.MCP] = mcp
	}
	if len(problems) > 0 {
		return Config{}, errors.Join(problems...)
	}
	return c, nil
}
