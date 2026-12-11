package remotefs

import (
	"os"
	"path/filepath"
	"strings"
	"syscall"
	"testing"

	"github.com/vaclovas2020/matrix/internal/sshconn"
	"golang.org/x/sys/unix"
)

func TestLocalServiceRoundTrip(t *testing.T) {
	s := NewService(sshconn.NewRegistry())
	dir := t.TempDir()
	p := filepath.Join(dir, "a.txt")

	must(t, s.CreateFile(LocalID, p))
	if err := s.CreateFile(LocalID, p); err == nil {
		t.Fatal("creating an existing file should fail")
	}
	must(t, os.Chmod(p, 0o600))
	must(t, unix.Setxattr(p, "user.matrix-test", []byte("tag"), 0))

	fc, err := s.ReadFile(LocalID, p)
	if err != nil {
		t.Fatal(err)
	}
	res, err := s.WriteFile(LocalID, p, "hello\n", fc.Mtime)
	if err != nil || res.Conflict {
		t.Fatalf("write: %+v %v", res, err)
	}
	if got, _ := os.ReadFile(p); string(got) != "hello\n" {
		t.Fatalf("content = %q", got)
	}
	if st, _ := os.Stat(p); st.Mode().Perm() != 0o600 {
		t.Fatalf("mode = %v, want 0600", st.Mode().Perm())
	}
	buf := make([]byte, 16)
	if n, err := unix.Getxattr(p, "user.matrix-test", buf); err != nil || string(buf[:n]) != "tag" {
		t.Fatalf("extended attribute lost on save: %q %v", buf[:max(n, 0)], err)
	}
	if res, err = s.WriteFile(LocalID, p, "stale", fc.Mtime-10); err != nil || !res.Conflict {
		t.Fatalf("expected conflict, got %+v %v", res, err)
	}

	sub := filepath.Join(dir, "sub", "deep")
	must(t, s.Mkdir(LocalID, sub))
	must(t, s.Rename(LocalID, p, filepath.Join(sub, "b.txt")))
	entries, err := s.ListDir(LocalID, dir)
	if err != nil || len(entries) != 1 || !entries[0].IsDir {
		t.Fatalf("entries = %+v %v", entries, err)
	}
	must(t, s.Delete(LocalID, filepath.Join(dir, "sub")))
	if files, _ := os.ReadDir(dir); len(files) != 0 {
		t.Fatalf("leftover files: %v", files)
	}
}

func TestLocalRename(t *testing.T) {
	dir := t.TempDir()
	a, b := filepath.Join(dir, "readme"), filepath.Join(dir, "other")
	must(t, os.WriteFile(a, []byte("a"), 0o644))
	must(t, os.WriteFile(b, []byte("b"), 0o644))

	if err := rename(localBackend{}, a, b); err == nil || !strings.Contains(err.Error(), "already exists") {
		t.Fatalf("rename over another file: %v", err)
	}
	// Works whether or not the disk is case-sensitive.
	must(t, rename(localBackend{}, a, filepath.Join(dir, "README")))
	files, _ := os.ReadDir(dir)
	if len(files) != 2 || files[0].Name() != "README" {
		t.Fatalf("files = %v", files)
	}
}

func TestLocalReadRejectsFIFO(t *testing.T) {
	p := filepath.Join(t.TempDir(), "pipe")
	must(t, syscall.Mkfifo(p, 0o644))
	if _, err := readFile(localBackend{}, p); err == nil {
		t.Fatal("expected error for FIFO")
	}
}

func TestLocalSelection(t *testing.T) {
	dir, err := filepath.EvalSymlinks(t.TempDir())
	must(t, err)
	p := filepath.Join(dir, "f.txt")
	must(t, os.WriteFile(p, nil, 0o644))

	if sel, err := localSelection(dir); err != nil || sel != (LocalSelection{Root: dir}) {
		t.Fatalf("folder: %+v %v", sel, err)
	}
	if sel, err := localSelection(p); err != nil || sel != (LocalSelection{Root: dir, File: p}) {
		t.Fatalf("file: %+v %v", sel, err)
	}
}
