package plugins

import (
	"context"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func TestListBuiltinsFirst(t *testing.T) {
	s, _ := testService(t)
	for _, id := range []string{"zeta", "alpha"} {
		if _, err := s.InstallFile(writePlugin(t, simplePlugin(id, "1.0.0"))); err != nil {
			t.Fatal(err)
		}
	}
	// Not plugins: a file, a folder with an invalid name, one named like a built-in.
	_ = os.WriteFile(filepath.Join(s.dir, "notes.txt"), nil, 0o644)
	_ = os.Mkdir(filepath.Join(s.dir, "Bad Name"), 0o755)
	_ = os.Mkdir(filepath.Join(s.dir, "claude-code"), 0o755)

	var ids []string
	for _, p := range s.List() {
		ids = append(ids, p.ID)
	}
	if got := strings.Join(ids, ","); got != "claude-code,alpha,zeta" {
		t.Errorf("List = %s", got)
	}
	if p := s.List()[0]; !p.Builtin || !p.Enabled || p.Name != "Claude Code" {
		t.Errorf("built-in = %+v", p)
	}
}

func TestListShowsBrokenPlugins(t *testing.T) {
	s, _ := testService(t)
	_ = os.MkdirAll(filepath.Join(s.dir, "broken"), 0o755)
	moved := writePlugin(t, simplePlugin("other", "1.0.0"))
	if err := os.Rename(moved, filepath.Join(s.dir, "moved")); err != nil {
		t.Fatal(err)
	}
	list := s.List()
	if len(list) != 3 {
		t.Fatalf("List = %+v", list)
	}
	byID := map[string]Plugin{}
	for _, p := range list {
		byID[p.ID] = p
	}
	if p := byID["broken"]; p.Name != "broken" || !strings.Contains(p.Error, "no plugin.json") {
		t.Errorf("broken = %+v", p)
	}
	if p := byID["moved"]; !strings.Contains(p.Error, `"other"`) {
		t.Errorf("moved = %+v", p)
	}
	// Still uninstalled.
	if err := s.Uninstall("broken"); err != nil {
		t.Error(err)
	}
}

func TestEnableDisablePersists(t *testing.T) {
	s, changed := testService(t)
	if _, err := s.InstallFile(writePlugin(t, simplePlugin("x", "1.0.0"))); err != nil {
		t.Fatal(err)
	}
	*changed = 0
	if err := s.SetEnabled("claude-code", false); err != nil {
		t.Fatal(err)
	}
	if err := s.SetEnabled("x", false); err != nil {
		t.Fatal(err)
	}
	if *changed != 2 {
		t.Errorf("windows told %d times", *changed)
	}
	if err := s.SetEnabled("nope", true); err == nil {
		t.Error("enabled an unknown plugin")
	}

	again := newService("1.7.0", []Manifest{claude}, filepath.Dir(s.dir))
	for _, p := range again.List() {
		if p.Enabled {
			t.Errorf("%s enabled after a restart", p.ID)
		}
	}
	if err := again.SetEnabled("x", true); err != nil {
		t.Fatal(err)
	}
	b, _ := os.ReadFile(again.settingsPath)
	if got := strings.Join(strings.Fields(string(b)), ""); got != `{"disabled":["claude-code"]}` {
		t.Errorf("plugins.json = %s", got)
	}
}

func TestSettingsIgnoreBrokenFile(t *testing.T) {
	base := t.TempDir()
	_ = os.WriteFile(filepath.Join(base, "plugins.json"), []byte("{"), 0o644)
	s := newService("1.7.0", []Manifest{claude}, base)
	if !s.List()[0].Enabled {
		t.Error("a broken plugins.json disabled the built-in")
	}
}

func TestSetEnabledFailsToSave(t *testing.T) {
	s, changed := testService(t)
	// plugins.json can't be written where a folder is in the way.
	if err := os.MkdirAll(s.settingsPath+".tmp", 0o755); err != nil {
		t.Fatal(err)
	}
	if err := s.SetEnabled("claude-code", false); err == nil {
		t.Fatal("no error")
	}
	if !s.List()[0].Enabled || *changed != 0 {
		t.Error("the change was kept")
	}

	noDir := newService("1.7.0", []Manifest{claude}, "")
	noDir.changed = func() {}
	if err := noDir.SetEnabled("claude-code", false); err == nil {
		t.Error("saved without a folder")
	}
}

func TestUninstall(t *testing.T) {
	s, changed := testService(t)
	if _, err := s.InstallFile(writePlugin(t, simplePlugin("x", "1.0.0"))); err != nil {
		t.Fatal(err)
	}
	if err := s.SetEnabled("x", false); err != nil {
		t.Fatal(err)
	}
	*changed = 0
	if err := s.Uninstall("claude-code"); err == nil || !strings.Contains(err.Error(), "can't be uninstalled") {
		t.Errorf("uninstalled a built-in: %v", err)
	}
	for _, id := range []string{"nope", "../x", ""} {
		if err := s.Uninstall(id); err == nil {
			t.Errorf("uninstalled %q", id)
		}
	}
	if err := s.Uninstall("x"); err != nil {
		t.Fatal(err)
	}
	if _, err := os.Stat(filepath.Join(s.dir, "x")); !os.IsNotExist(err) {
		t.Error("the folder is still there")
	}
	if s.disabled["x"] {
		t.Error("still remembered as disabled")
	}
	if *changed != 1 {
		t.Errorf("windows told %d times", *changed)
	}
}

func TestRemovesLeftovers(t *testing.T) {
	base := t.TempDir()
	dir := filepath.Join(base, "plugins")
	for _, n := range []string{".install-1", ".replace-2", ".download-3", "kept"} {
		_ = os.MkdirAll(filepath.Join(dir, n), 0o755)
	}
	newService("1.7.0", nil, base)
	entries, _ := os.ReadDir(dir)
	if len(entries) != 1 || entries[0].Name() != "kept" {
		t.Errorf("left %v", entries)
	}
}

func TestPickFile(t *testing.T) {
	s, _ := testService(t)
	s.pick = func(context.Context) (string, error) { return "/tmp/p.zip", nil }
	if p, err := s.PickFile(context.Background()); p != "/tmp/p.zip" || err != nil {
		t.Errorf("PickFile = %q, %v", p, err)
	}
}

func TestInspectFails(t *testing.T) {
	s, _ := testService(t)
	if _, err := s.Inspect(filepath.Join(t.TempDir(), "none")); err == nil {
		t.Error("no error")
	}
}

func TestNewServiceUsesConfigDir(t *testing.T) {
	t.Setenv("HOME", t.TempDir())
	s := NewService("dev", nil)
	if !strings.HasSuffix(s.dir, filepath.Join("Matrix", "plugins")) || s.marketplace != DefaultMarketplace {
		t.Errorf("dir = %s, marketplace = %s", s.dir, s.marketplace)
	}
	// Doesn't panic without a window to tell.
	s.changed()
}
