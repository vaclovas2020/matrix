package remotefs

import (
	"errors"
	"net"
	"os"
	"path/filepath"
	"reflect"
	"strings"
	"testing"

	"github.com/wailsapp/wails/v3/pkg/application"
)

func TestDropped(t *testing.T) {
	target := &application.DropTargetDetails{Attributes: map[string]string{"class": "row", DropTargetAttribute: "/repo/src"}}
	got, ok := Dropped([]string{"/Users/me/a.txt"}, target)
	if !ok || !reflect.DeepEqual(got, Drop{Files: []string{"/Users/me/a.txt"}, Dir: "/repo/src"}) {
		t.Fatalf("got %+v %v", got, ok)
	}
	for _, tc := range []struct {
		files  []string
		target *application.DropTargetDetails
	}{
		{nil, target},
		{[]string{"/a"}, nil},
		{[]string{"/a"}, &application.DropTargetDetails{Attributes: map[string]string{"class": "row"}}},
	} {
		if _, ok := Dropped(tc.files, tc.target); ok {
			t.Errorf("%v on %+v: dropped", tc.files, tc.target)
		}
	}
}

// finder makes the files a user drags from Finder: a file, and a folder with a file in a
// subfolder, a link and a socket in it.
func finder(t *testing.T) (file, folder string) {
	t.Helper()
	dir := t.TempDir()
	file = filepath.Join(dir, "notes.txt")
	must(t, os.WriteFile(file, []byte("notes"), 0o600))
	folder = filepath.Join(dir, "site")
	must(t, os.MkdirAll(filepath.Join(folder, "css"), 0o755))
	must(t, os.WriteFile(filepath.Join(folder, "css", "main.css"), []byte("body{}"), 0o644))
	must(t, os.WriteFile(filepath.Join(folder, "run.sh"), []byte("#!/bin/sh"), 0o755))
	must(t, os.Symlink("css/main.css", filepath.Join(folder, "style.css")))
	// Socket paths are short; a temp folder's can be too long.
	sock, err := net.Listen("unix", filepath.Join(folder, "s"))
	if err == nil {
		t.Cleanup(func() { sock.Close() })
	}
	return file, folder
}

func read(t *testing.T, p string) string {
	t.Helper()
	b, err := os.ReadFile(p)
	if err != nil {
		t.Fatal(err)
	}
	return string(b)
}

func checkImported(t *testing.T, dest string) {
	t.Helper()
	if got := read(t, filepath.Join(dest, "notes.txt")); got != "notes" {
		t.Errorf("notes.txt: %q", got)
	}
	if got := read(t, filepath.Join(dest, "site", "css", "main.css")); got != "body{}" {
		t.Errorf("main.css: %q", got)
	}
	for name, want := range map[string]os.FileMode{"notes.txt": 0o600, "site/run.sh": 0o755, "site": 0o755} {
		if fi, err := os.Stat(filepath.Join(dest, name)); err != nil || fi.Mode().Perm() != want {
			t.Errorf("%s: mode %v %v, want %v", name, fi.Mode().Perm(), err, want)
		}
	}
	if target, err := os.Readlink(filepath.Join(dest, "site", "style.css")); err != nil || target != "css/main.css" {
		t.Errorf("link: %q %v", target, err)
	}
	if _, err := os.Lstat(filepath.Join(dest, "site", "s")); err == nil {
		t.Error("copied a socket")
	}
}

func TestImportLocally(t *testing.T) {
	file, folder := finder(t)
	dest := t.TempDir()
	n, err := importAll(localBackend{}, true, []string{file, folder}, dest, false)
	if err != nil || n != 2 {
		t.Fatalf("got %d %v", n, err)
	}
	checkImported(t, dest)
}

func TestImportOverSFTP(t *testing.T) {
	file, folder := finder(t)
	dest := t.TempDir()
	n, err := importAll(newTestClient(t), false, []string{file, folder}, dest, false)
	if err != nil || n != 2 {
		t.Fatalf("got %d %v", n, err)
	}
	checkImported(t, dest)
}

func TestImportSkipsOrReplacesWhatIsThere(t *testing.T) {
	file, folder := finder(t)
	dest := t.TempDir()
	must(t, os.WriteFile(filepath.Join(dest, "notes.txt"), []byte("mine"), 0o644))
	must(t, os.MkdirAll(filepath.Join(dest, "site", "old"), 0o755))

	n, err := importAll(localBackend{}, true, []string{file, folder}, dest, false)
	if err != nil || n != 0 || read(t, filepath.Join(dest, "notes.txt")) != "mine" {
		t.Fatalf("skip: %d %v", n, err)
	}
	n, err = importAll(localBackend{}, true, []string{file, folder}, dest, true)
	if err != nil || n != 2 {
		t.Fatalf("replace: %d %v", n, err)
	}
	checkImported(t, dest)
	// A folder is replaced as a whole, as Finder does.
	if _, err := os.Stat(filepath.Join(dest, "site", "old")); err == nil {
		t.Error("kept what the replaced folder had")
	}
}

func TestImportIntoWhereItIs(t *testing.T) {
	file, folder := finder(t)
	// Dropped on the folder it's in: nothing to do, and it must not be emptied.
	n, err := importAll(localBackend{}, true, []string{file}, filepath.Dir(file), true)
	if err != nil || n != 0 || read(t, file) != "notes" {
		t.Fatalf("onto itself: %d %v", n, err)
	}
	for _, dir := range []string{folder, filepath.Join(folder, "css")} {
		if _, err := importAll(localBackend{}, true, []string{folder}, dir, true); err == nil || !strings.Contains(err.Error(), "into itself") {
			t.Errorf("into %s: %v", dir, err)
		}
	}
	if read(t, filepath.Join(folder, "css", "main.css")) != "body{}" {
		t.Error("changed the folder")
	}
}

func TestImportFailures(t *testing.T) {
	file, _ := finder(t)
	dest := t.TempDir()
	if _, err := importAll(localBackend{}, true, []string{filepath.Join(dest, "missing")}, t.TempDir(), false); err == nil {
		t.Error("imported a missing file")
	}
	if _, err := importAll(localBackend{}, true, []string{file}, filepath.Join(dest, "no", "such", "dir"), false); err == nil {
		t.Error("imported into a missing folder")
	}
	unreadable := filepath.Join(t.TempDir(), "secret")
	must(t, os.WriteFile(unreadable, []byte("x"), 0o000))
	if _, err := importAll(localBackend{}, true, []string{unreadable}, dest, false); err == nil && os.Geteuid() != 0 {
		t.Error("imported a file it can't read")
	}
	// What is there can't be replaced.
	must(t, os.WriteFile(filepath.Join(dest, "notes.txt"), []byte("mine"), 0o644))
	if _, err := importAll(stuck{}, true, []string{file}, dest, true); !errors.Is(err, errStuck) {
		t.Errorf("replace: %v", err)
	}
}

var errStuck = errors.New("stuck")

// stuck can't remove anything.
type stuck struct{ localBackend }

func (stuck) RemoveAll(string) error { return errStuck }

func TestServiceImport(t *testing.T) {
	s, id := connect(t)
	file, folder := finder(t)
	dest := t.TempDir()
	n, err := s.Import(id, []string{file, folder}, dest, false)
	if err != nil || n != 2 {
		t.Fatalf("over SSH: %d %v", n, err)
	}
	checkImported(t, dest)

	dest = t.TempDir()
	if n, err := s.Import(LocalID, []string{file}, dest, false); err != nil || n != 1 {
		t.Fatalf("locally: %d %v", n, err)
	}
	if _, err := s.Import("gone", []string{file}, dest, false); err == nil {
		t.Fatal("imported over a closed connection")
	}
}
