package remotefs

import (
	"errors"
	"io"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/vaclovas2020/matrix/internal/sshconn"
)

var errInjected = errors.New("injected failure")

// faulty is a backend whose listed operations fail. "Write" and "Close" fail
// writes to and closing of the files it opens; "OpenFile tmp" fails only
// opening the temporary file of an atomic save.
type faulty struct {
	backend
	fail map[string]bool
}

func failing(ops ...string) faulty {
	f := faulty{backend: localBackend{}, fail: map[string]bool{}}
	for _, op := range ops {
		f.fail[op] = true
	}
	return f
}

func (f faulty) Getwd() (string, error) {
	if f.fail["Getwd"] {
		return "", errInjected
	}
	return f.backend.Getwd()
}

func (f faulty) Chmod(p string, m os.FileMode) error {
	if f.fail["Chmod"] {
		return errInjected
	}
	return f.backend.Chmod(p, m)
}

func (f faulty) PosixRename(from, to string) error {
	if f.fail["PosixRename"] {
		return errInjected
	}
	return f.backend.PosixRename(from, to)
}

func (f faulty) Rename(from, to string) error {
	if f.fail["Rename"] {
		return errInjected
	}
	return f.backend.Rename(from, to)
}

func (f faulty) OpenFile(p string, flags int) (io.ReadWriteCloser, error) {
	if f.fail["OpenFile"] || (f.fail["OpenFile tmp"] && strings.Contains(p, ".matrix-")) {
		return nil, errInjected
	}
	file, err := f.backend.OpenFile(p, flags)
	if err != nil {
		return nil, err
	}
	return faultyFile{file, f.fail}, nil
}

type faultyFile struct {
	io.ReadWriteCloser
	fail map[string]bool
}

func (f faultyFile) Write(b []byte) (int, error) {
	if f.fail["Write"] {
		return 0, errInjected
	}
	return f.ReadWriteCloser.Write(b)
}

func (f faultyFile) Close() error {
	err := f.ReadWriteCloser.Close()
	if f.fail["Close"] {
		return errInjected
	}
	return err
}

func onlyFile(t *testing.T, dir, want string) {
	t.Helper()
	files, err := os.ReadDir(dir)
	must(t, err)
	if len(files) != 1 || files[0].Name() != want {
		t.Fatalf("files = %v, want just %s (no temporary file left)", files, want)
	}
}

func TestAtomicWriteFailuresFallBackOrCleanUp(t *testing.T) {
	for _, tc := range []struct {
		name   string
		fail   []string
		exists bool
		// wantErr is whether writeFile fails; otherwise the in-place write or
		// the plain rename saves the file.
		wantErr bool
	}{
		{name: "temp file can't be made", fail: []string{"OpenFile tmp"}, exists: true},
		{name: "mode can't be set", fail: []string{"Chmod"}, exists: true},
		{name: "replacing fails", fail: []string{"PosixRename"}, exists: true},
		{name: "no posix rename, new file", fail: []string{"PosixRename"}},
		{name: "no rename at all, new file", fail: []string{"PosixRename", "Rename"}},
		{name: "writes fail", fail: []string{"Write"}, exists: true, wantErr: true},
		{name: "close fails", fail: []string{"Close"}, exists: true, wantErr: true},
	} {
		t.Run(tc.name, func(t *testing.T) {
			dir := t.TempDir()
			p := filepath.Join(dir, "f.txt")
			if tc.exists {
				must(t, os.WriteFile(p, []byte("old"), 0o600))
			}
			res, err := writeFile(failing(tc.fail...), p, []byte("new"), 0)
			if tc.wantErr {
				if err == nil {
					t.Fatalf("expected an error, got %+v", res)
				}
			} else {
				if err != nil || res.Mtime == 0 {
					t.Fatalf("write: %+v %v", res, err)
				}
				if got, _ := os.ReadFile(p); string(got) != "new" {
					t.Fatalf("content = %q", got)
				}
			}
			onlyFile(t, dir, "f.txt")
		})
	}
}

func TestWriteFileErrors(t *testing.T) {
	dir := t.TempDir()
	if _, err := writeFile(localBackend{}, dir, []byte("x"), 0); err == nil || !strings.Contains(err.Error(), "is a directory") {
		t.Errorf("writing over a folder: %v", err)
	}
	// Neither the atomic save nor the in-place write can create the file.
	if _, err := writeFile(failing("OpenFile"), filepath.Join(dir, "new.txt"), []byte("x"), 0); err == nil {
		t.Error("expected an error when the file can't be opened")
	}
	if _, err := writeFile(localBackend{}, filepath.Join(dir, "missing", "f.txt"), []byte("x"), 0); err == nil {
		t.Error("expected an error in a missing folder")
	}
}

func TestReadFileErrorsAndLimits(t *testing.T) {
	dir := t.TempDir()
	if _, err := readFile(localBackend{}, filepath.Join(dir, "missing")); err == nil {
		t.Error("missing file read")
	}
	if _, err := readFile(localBackend{}, dir); err == nil || !strings.Contains(err.Error(), "is a directory") {
		t.Errorf("folder read: %v", err)
	}

	big := filepath.Join(dir, "big.log")
	must(t, os.WriteFile(big, nil, 0o644))
	must(t, os.Truncate(big, MaxEditableSize+1))
	if fc, err := readFile(localBackend{}, big); err != nil || !fc.TooLarge || fc.Content != "" {
		t.Errorf("large file: %+v %v", fc, err)
	}

	locked := filepath.Join(dir, "locked")
	must(t, os.WriteFile(locked, []byte("x"), 0o644))
	if _, err := readFile(failing("OpenFile"), locked); err == nil {
		t.Error("expected an error when the file can't be opened")
	}

	latin1 := filepath.Join(dir, "latin1.txt")
	must(t, os.WriteFile(latin1, []byte("caf\xe9"), 0o644))
	if fc, err := readFile(localBackend{}, latin1); err != nil || !fc.Binary {
		t.Errorf("invalid UTF-8 should count as binary: %+v %v", fc, err)
	}
}

func TestIsBinaryLooksAtTheStartForZeroBytes(t *testing.T) {
	data := []byte(strings.Repeat("a", 9000) + "\x00")
	// The zero byte is past the first 8 KiB, but it is valid UTF-8.
	if isBinary(data) {
		t.Fatal("a zero byte past the first 8 KiB made the file binary")
	}
}

func TestResolveDirLocal(t *testing.T) {
	home := t.TempDir()
	t.Setenv("HOME", home)
	home, err := filepath.EvalSymlinks(home)
	must(t, err)
	must(t, os.Mkdir(filepath.Join(home, "src"), 0o755))
	s := NewService(sshconn.NewRegistry())

	if got, err := s.Home(LocalID); err != nil || got == "" {
		t.Fatalf("home: %q %v", got, err)
	}
	for in, want := range map[string]string{
		"":       home,
		"~":      home,
		" ~/src": filepath.Join(home, "src"),
		"src":    filepath.Join(home, "src"),
	} {
		if got, err := s.ResolveDir(LocalID, in); err != nil || got != want {
			t.Errorf("ResolveDir(%q) = %q, %v; want %q", in, got, err, want)
		}
	}
	if _, err := s.ResolveDir(LocalID, "~/missing"); err == nil {
		t.Error("resolved a missing folder")
	}
	for _, in := range []string{"~", "relative"} {
		if _, err := resolveDir(failing("Getwd"), in); err == nil {
			t.Errorf("%q: expected the home folder error", in)
		}
	}
}

func TestListDirErrorsAndBrokenLinks(t *testing.T) {
	dir := t.TempDir()
	if _, err := listDir(localBackend{}, filepath.Join(dir, "missing")); err == nil {
		t.Error("listed a missing folder")
	}
	must(t, os.Symlink(filepath.Join(dir, "gone"), filepath.Join(dir, "broken")))
	entries, err := listDir(localBackend{}, dir)
	if err != nil || len(entries) != 1 || !entries[0].IsSymlink || entries[0].IsDir {
		t.Fatalf("broken link: %+v %v", entries, err)
	}
}

func TestLocalSelectionMissing(t *testing.T) {
	if _, err := localSelection(filepath.Join(t.TempDir(), "missing")); err == nil {
		t.Fatal("selected a missing path")
	}
}

func TestDeleteRefusesRoot(t *testing.T) {
	s := NewService(sshconn.NewRegistry())
	for _, p := range []string{"/", ".", "/..", ""} {
		if err := s.Delete(LocalID, p); err == nil || !strings.Contains(err.Error(), "root") {
			t.Errorf("Delete(%q): %v", p, err)
		}
	}
}

func TestUnknownConnection(t *testing.T) {
	s := NewService(sshconn.NewRegistry())
	const id = "closed"
	errs := map[string]error{}
	_, errs["Home"] = s.Home(id)
	_, errs["ResolveDir"] = s.ResolveDir(id, "/")
	_, errs["ListDir"] = s.ListDir(id, "/")
	_, errs["ReadFile"] = s.ReadFile(id, "/f")
	_, errs["WriteFile"] = s.WriteFile(id, "/f", "", 0)
	errs["CreateFile"] = s.CreateFile(id, "/f")
	errs["Mkdir"] = s.Mkdir(id, "/d")
	errs["Rename"] = s.Rename(id, "/a", "/b")
	errs["Delete"] = s.Delete(id, "/d")
	for name, err := range errs {
		if err == nil || !strings.Contains(err.Error(), "not connected") {
			t.Errorf("%s: %v", name, err)
		}
	}
}

func TestCopyXattrsWithoutAttributes(t *testing.T) {
	dir := t.TempDir()
	from, to := filepath.Join(dir, "a"), filepath.Join(dir, "b")
	must(t, os.WriteFile(from, nil, 0o644))
	must(t, os.WriteFile(to, nil, 0o644))
	copyXattrs(from, to)                          // nothing to copy
	copyXattrs(filepath.Join(dir, "missing"), to) // can't be listed
}
