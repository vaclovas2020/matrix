package mcp

import (
	"os"
	"path/filepath"
	"testing"
)

func TestChanges(t *testing.T) {
	onBoth(t, func(t *testing.T, s *Service, connID, home string) {
		log := filepath.Join(home, changeLog)
		cursor := ""
		check := func(what string, want bool) {
			t.Helper()
			got, err := s.Changes(connID, "/w", cursor)
			if err != nil || got.Changed != want {
				t.Fatalf("%s: %+v, %v", what, got, err)
			}
			cursor = got.Cursor
		}
		add := func(lines string) {
			t.Helper()
			f, err := os.OpenFile(log, os.O_APPEND|os.O_WRONLY, 0)
			if err != nil {
				t.Fatal(err)
			}
			defer f.Close()
			if _, err := f.WriteString(lines); err != nil {
				t.Fatal(err)
			}
		}
		check("no log", false)
		check("still no log", false)
		write(t, log, "{\"log\":\"1\"}\n{\"path\":\"/w/a\"}\n", 0o600)
		check("a new log", true)
		check("nothing more", false)
		add("{\"path\":\"/other/a\"}\n{\"path\":\"/w2/a\"}\n")
		check("elsewhere", false)
		add("{\"path\":\"/x\"}\n{\"path\":\"/w/b/c\"}\n")
		check("inside", true)
		add("{\"path\":\"/w\"}\n")
		check("the folder itself", true)
		add("nonsense\n{}\n")
		check("nothing useful", false)

		// Started over, and grown past where the old one was read to.
		write(t, log, "{\"log\":\"2\"}\n{\"path\":\"/w/a\"}\n", 0o600)
		for range 20 {
			add("{\"path\":\"/other\"}\n")
		}
		check("started over", true)
		check("nothing more", false)

		// What was there before a folder was opened is no change.
		cursor = ""
		check("first look", false)
		check("nothing more", false)
		if err := os.Remove(log); err != nil {
			t.Fatal(err)
		}
		check("removed", false)
	})
}

func TestChangesFailures(t *testing.T) {
	s, _, home := setup(t)
	if _, err := s.Changes("gone", "/w", ""); err == nil {
		t.Fatal("read from a machine that isn't connected")
	}
	write(t, filepath.Join(home, ".local/state/matrix"), "a file in the way", 0o644)
	if got, err := s.Changes("local", "/w", "1:5"); err == nil || got.Cursor != "1:5" {
		t.Fatalf("got %+v, %v", got, err)
	}
}

func TestRelated(t *testing.T) {
	for _, c := range []struct {
		a, b string
		want bool
	}{{"/w/a", "/w", true}, {"/w", "/w/a", true}, {"/w", "/w", true}, {"/w", "/w/", true}, {"/w2", "/w", false}, {"/a", "/", true}} {
		if related(c.a, c.b) != c.want {
			t.Errorf("related(%q, %q) = %t", c.a, c.b, !c.want)
		}
	}
}
