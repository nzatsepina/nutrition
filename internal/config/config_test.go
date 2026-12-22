package config

import (
	"maps"
	"strings"
	"testing"

	"github.com/nzatsepina/nutrition/internal/access"
)

var good = map[string]string{
	"NUTRITION_ACCESS_TEAM":   "example.cloudflareaccess.com",
	"NUTRITION_AUDIENCE_SITE": strings.Repeat("a", 64),
}

func env(changes map[string]string) func(string) string {
	settings := maps.Clone(good)
	maps.Copy(settings, changes)
	return func(name string) string { return settings[name] }
}

func TestGoodSettingsAreRead(t *testing.T) {
	t.Parallel()
	c, err := load(env(nil))
	if err != nil || c.Team != good["NUTRITION_ACCESS_TEAM"] || c.Audiences[access.Site] != good["NUTRITION_AUDIENCE_SITE"] {
		t.Errorf("got %+v, %v", c, err)
	}
}

func TestAWrongSettingIsNamedAndItsValueIsNot(t *testing.T) {
	t.Parallel()
	for name, values := range map[string][]string{
		"NUTRITION_ACCESS_TEAM": {"", "example", "https://example.cloudflareaccess.com", "example.cloudflareaccess.com/",
			"example.cloudflareaccess.com.example.test", "cloudflareaccess.com", "example.cloudflareaccess.com\n"},
		"NUTRITION_AUDIENCE_SITE": {"", "abc", strings.Repeat("g", 64), strings.Repeat("a", 65), strings.Repeat("a", 64) + "\n"},
	} {
		for _, value := range values {
			c, err := load(env(map[string]string{name: value}))
			if err == nil {
				t.Errorf("%s=%q was taken", name, value)
				continue
			}
			if !strings.Contains(err.Error(), name) {
				t.Errorf("%s=%q: the error does not name it: %v", name, value, err)
			}
			if len(value) > 60 && strings.Contains(err.Error(), value) {
				t.Errorf("%s: the error repeats the value", name)
			}
			if c.Team != "" || c.Audiences != nil {
				t.Errorf("%s=%q: settings came back beside the error", name, value)
			}
		}
	}
}

func TestEveryProblemIsNamedAtOnce(t *testing.T) {
	t.Parallel()
	_, err := load(func(string) string { return "" })
	for name := range good {
		if err == nil || !strings.Contains(err.Error(), name) {
			t.Errorf("%s is not named: %v", name, err)
		}
	}
}
