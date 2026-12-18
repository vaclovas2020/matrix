package plugins

import (
	"context"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/wailsapp/wails/v3/pkg/application"
)

func TestAutoUpdateSetting(t *testing.T) {
	base := t.TempDir()
	s := newService("1.7.0", nil, base)
	n := 0
	s.changed = func() { n++ }
	if !s.AutoUpdate() {
		t.Fatal("auto-update is off by default")
	}
	if err := s.SetAutoUpdate(false); err != nil {
		t.Fatal(err)
	}
	if s.AutoUpdate() || n != 1 {
		t.Fatalf("AutoUpdate = %v, changed %d times", s.AutoUpdate(), n)
	}
	if b, _ := os.ReadFile(filepath.Join(base, "plugins.json")); !strings.Contains(string(b), `"autoUpdate": false`) {
		t.Errorf("plugins.json = %s", b)
	}
	if newService("1.7.0", nil, base).AutoUpdate() {
		t.Error("the setting isn't kept")
	}
	if err := s.SetAutoUpdate(true); err != nil {
		t.Fatal(err)
	}
	if b, _ := os.ReadFile(filepath.Join(base, "plugins.json")); strings.Contains(string(b), "autoUpdate") {
		t.Errorf("plugins.json = %s", b)
	}
	if !newService("1.7.0", nil, base).AutoUpdate() {
		t.Error("turning it back on isn't kept")
	}
}

func TestAutoUpdateSettingBrokenFile(t *testing.T) {
	base := t.TempDir()
	if err := os.WriteFile(filepath.Join(base, "plugins.json"), []byte("{"), 0o644); err != nil {
		t.Fatal(err)
	}
	if !newService("1.7.0", nil, base).AutoUpdate() {
		t.Error("a broken plugins.json turns auto-update off")
	}
}

func TestSetAutoUpdateFailsWithoutFolder(t *testing.T) {
	s := newService("1.7.0", nil, "")
	if err := s.SetAutoUpdate(false); err == nil {
		t.Fatal("saved without a folder")
	}
	if !s.AutoUpdate() {
		t.Error("the setting changed though it wasn't saved")
	}
}

func TestCatalogueNewer(t *testing.T) {
	s, _ := testService(t)
	m := newMarket(t, s)
	for _, id := range []string{"same", "older", "newer", "absent", "broken"} {
		m.offer(t, id, "2.0.0", simplePlugin(id, "2.0.0"))
	}
	install := func(id, version string) {
		if _, err := s.InstallFile(writePlugin(t, simplePlugin(id, version))); err != nil {
			t.Fatal(err)
		}
	}
	install("same", "2.0.0")
	install("older", "3.0.0")
	install("newer", "1.9.9")
	// A plugin whose manifest can't be read has no version to compare.
	if err := os.MkdirAll(filepath.Join(s.dir, "broken"), 0o755); err != nil {
		t.Fatal(err)
	}
	list, err := s.Catalogue()
	if err != nil {
		t.Fatal(err)
	}
	for _, l := range list {
		if l.Newer != (l.ID == "newer") {
			t.Errorf("%s (installed %q): Newer = %v", l.ID, l.Installed, l.Newer)
		}
	}
}

func TestUpdateAll(t *testing.T) {
	s, changed := testService(t)
	m := newMarket(t, s)
	m.offer(t, "a", "1.1.0", simplePlugin("a", "1.1.0"))
	m.offer(t, "b", "2.0.0", simplePlugin("b", "2.0.0"))
	m.offer(t, "c", "1.0.0", simplePlugin("c", "1.0.0"))
	m.offer(t, "d", "1.0.0", simplePlugin("d", "1.0.0"))
	m.listings[1].SHA256 = strings.Repeat("0", 64) // b's download doesn't match
	for _, p := range [][2]string{{"a", "1.0.0"}, {"b", "1.0.0"}, {"c", "1.0.0"}} {
		if _, err := s.InstallFile(writePlugin(t, simplePlugin(p[0], p[1]))); err != nil {
			t.Fatal(err)
		}
	}
	*changed = 0
	updated, err := s.UpdateAll()
	if err == nil || !strings.Contains(err.Error(), "updating Plugin b") {
		t.Errorf("err = %v", err)
	}
	if len(updated) != 1 || updated[0].ID != "a" || updated[0].Version != "1.1.0" {
		t.Errorf("updated = %+v", updated)
	}
	s.mu.Lock()
	versions := [4]string{s.installedVersion("a"), s.installedVersion("b"), s.installedVersion("c"), s.installedVersion("d")}
	s.mu.Unlock()
	if versions != [4]string{"1.1.0", "1.0.0", "1.0.0", ""} {
		t.Errorf("installed = %v", versions)
	}
	if *changed != 1 {
		t.Errorf("windows told %d times", *changed)
	}
}

func TestUpdateAllMarketplaceDown(t *testing.T) {
	s, _ := testService(t)
	m := newMarket(t, s)
	m.status = 500
	if _, err := s.UpdateAll(); err == nil {
		t.Fatal("no error")
	}
}

// loopService checks for updates every few milliseconds and reports what it updated.
func loopService(t *testing.T) (*Service, *market, chan []string) {
	s, _ := testService(t)
	m := newMarket(t, s)
	got := make(chan []string, 10)
	s.updated = func(names []string) { got <- names }
	s.firstCheck, s.checkEvery = time.Millisecond, 5*time.Millisecond
	return s, m, got
}

func TestAutoUpdateLoop(t *testing.T) {
	s, m, got := loopService(t)
	m.offer(t, "a", "1.1.0", simplePlugin("a", "1.1.0"))
	if _, err := s.InstallFile(writePlugin(t, simplePlugin("a", "1.0.0"))); err != nil {
		t.Fatal(err)
	}
	if err := s.ServiceStartup(context.Background(), application.ServiceOptions{}); err != nil {
		t.Fatal(err)
	}
	defer func() { _ = s.ServiceShutdown() }()
	select {
	case names := <-got:
		if len(names) != 1 || names[0] != "Plugin a 1.1.0" {
			t.Errorf("updated %v", names)
		}
	case <-time.After(5 * time.Second):
		t.Fatal("not updated")
	}
	// Once up to date, nothing more is reported.
	select {
	case names := <-got:
		t.Errorf("updated again: %v", names)
	case <-time.After(50 * time.Millisecond):
	}
}

func TestAutoUpdateLoopOff(t *testing.T) {
	s, m, got := loopService(t)
	m.offer(t, "a", "1.1.0", simplePlugin("a", "1.1.0"))
	if _, err := s.InstallFile(writePlugin(t, simplePlugin("a", "1.0.0"))); err != nil {
		t.Fatal(err)
	}
	if err := s.SetAutoUpdate(false); err != nil {
		t.Fatal(err)
	}
	ctx, cancel := context.WithCancel(context.Background())
	done := make(chan struct{})
	go func() { s.autoUpdateLoop(ctx); close(done) }()
	select {
	case names := <-got:
		t.Errorf("updated though off: %v", names)
	case <-time.After(50 * time.Millisecond):
	}
	cancel()
	select {
	case <-done:
	case <-time.After(5 * time.Second):
		t.Fatal("the loop didn't stop")
	}
}

func TestAutoUpdateLoopLogsFailures(t *testing.T) {
	s, m, got := loopService(t)
	m.status = 500
	ctx, cancel := context.WithCancel(context.Background())
	done := make(chan struct{})
	go func() { s.autoUpdateLoop(ctx); close(done) }()
	time.Sleep(30 * time.Millisecond)
	cancel()
	<-done
	if len(got) != 0 {
		t.Error("reported updates though the marketplace is down")
	}
}

func TestServiceShutdownBeforeStartup(t *testing.T) {
	s, _ := testService(t)
	if err := s.ServiceShutdown(); err != nil {
		t.Fatal(err)
	}
}
