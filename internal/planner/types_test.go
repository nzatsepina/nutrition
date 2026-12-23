package planner

import (
	"encoding/json"
	"os"
	"reflect"
	"sort"
	"strings"
	"testing"
)

// The screens' preview is built from the example file, so it and the types must not drift apart.
func TestSnapshotExampleHasTheTypesKeys(t *testing.T) {
	t.Parallel()
	raw, err := os.ReadFile("testdata/snapshot.json")
	if err != nil {
		t.Fatal(err)
	}
	var example any
	if err := json.Unmarshal(raw, &example); err != nil {
		t.Fatal(err)
	}

	used := map[string]bool{}
	var walk func(path string, typ reflect.Type, v any)
	walk = func(path string, typ reflect.Type, v any) {
		if typ.Kind() == reflect.Pointer {
			used[path] = used[path] || v != nil
			if v != nil {
				walk(path, typ.Elem(), v)
			}
			return
		}
		if v == nil {
			t.Errorf("%s is null", path)
			return
		}
		switch typ.Kind() {
		case reflect.Struct:
			used[path] = true
			object, ok := v.(map[string]any)
			if !ok {
				t.Errorf("%s is not an object", path)
				return
			}
			var want []string
			for i := range typ.NumField() {
				name := typ.Field(i).Tag.Get("json")
				want = append(want, name)
				walk(path+"."+name, typ.Field(i).Type, object[name])
			}
			var got []string
			for name := range object {
				got = append(got, name)
			}
			sort.Strings(want)
			sort.Strings(got)
			if strings.Join(want, ",") != strings.Join(got, ",") {
				t.Errorf("%s has the keys %v, want %v", path, got, want)
			}
		case reflect.Slice:
			list, ok := v.([]any)
			if !ok {
				t.Errorf("%s is not a list", path)
				return
			}
			used[path] = used[path] || len(list) > 0
			for _, e := range list {
				walk(path+"[]", typ.Elem(), e)
			}
		case reflect.Map:
			object, ok := v.(map[string]any)
			used[path] = used[path] || ok && len(object) > 0
		default:
			used[path] = true
		}
	}
	walk("snapshot", reflect.TypeFor[Snapshot](), example)

	for path, ok := range used {
		if !ok {
			t.Errorf("%s is never used", path)
		}
	}
}
