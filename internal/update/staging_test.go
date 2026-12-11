package update

import (
	"os"
	"path/filepath"
	"testing"
)

func stage(t *testing.T, dir, name, app, id string) string {
	t.Helper()
	s := filepath.Join(dir, name)
	contents := filepath.Join(s, app, "Contents")
	if err := os.MkdirAll(contents, 0o755); err != nil {
		t.Fatal(err)
	}
	plist := "<plist><dict><key>CFBundleIdentifier</key>\n<string>" + id + "</string></dict></plist>"
	if err := os.WriteFile(filepath.Join(contents, "Info.plist"), []byte(plist), 0o644); err != nil {
		t.Fatal(err)
	}
	return s
}

func exists(path string) bool { _, err := os.Lstat(path); return err == nil }

func TestCleanStagingRemovesOnlyOldMatrixUpdates(t *testing.T) {
	dir := t.TempDir()
	lockPath := filepath.Join(t.TempDir(), "cache", "instance.lock")

	old1 := stage(t, dir, "wails-update-1", bundleName, bundleID)
	old2 := stage(t, dir, "wails-update-2", bundleName, bundleID)
	keep := []string{
		stage(t, dir, "wails-update-3", "other.app", "com.example.other"),
		stage(t, dir, "wails-update-4", bundleName, "com.example.matrix"),
		stage(t, dir, ".", bundleName, bundleID), // the installed app itself
	}
	downloading := filepath.Join(dir, "wails-update-5")
	if err := os.MkdirAll(downloading, 0o755); err != nil {
		t.Fatal(err)
	}
	link := filepath.Join(dir, "wails-update-6")
	if err := os.Symlink(stage(t, t.TempDir(), "elsewhere", bundleName, bundleID), link); err != nil {
		t.Fatal(err)
	}
	keep = append(keep, downloading, link, filepath.Join(dir, bundleName))

	lock, err := cleanStaging(dir, lockPath)
	if err != nil {
		t.Fatal(err)
	}
	defer lock.Close()
	for _, p := range []string{old1, old2} {
		if exists(p) {
			t.Errorf("%s was not removed", p)
		}
	}
	for _, p := range keep {
		if !exists(p) {
			t.Errorf("%s should have been kept", p)
		}
	}
}

func TestCleanStagingLeavesUpdateOfRunningInstance(t *testing.T) {
	dir := t.TempDir()
	lockPath := filepath.Join(t.TempDir(), "instance.lock")

	first, err := cleanStaging(dir, lockPath)
	if err != nil {
		t.Fatal(err)
	}
	staged := stage(t, dir, "wails-update-1", bundleName, bundleID)

	second, err := cleanStaging(dir, lockPath)
	if err != nil {
		t.Fatal(err)
	}
	if !exists(staged) {
		t.Fatal("removed an update another instance is about to install")
	}

	first.Close()
	second.Close()
	third, err := cleanStaging(dir, lockPath)
	if err != nil {
		t.Fatal(err)
	}
	defer third.Close()
	if exists(staged) {
		t.Fatal("old update was not removed once no other instance was running")
	}
}

func TestInstallDir(t *testing.T) {
	for exe, want := range map[string]string{
		"/Applications/matrix.app/Contents/MacOS/matrix": "/Applications",
		"/Users/me/projects/matrix/bin/matrix":           "",
	} {
		if got := installDir(exe); got != want {
			t.Errorf("installDir(%q) = %q, want %q", exe, got, want)
		}
	}
}
