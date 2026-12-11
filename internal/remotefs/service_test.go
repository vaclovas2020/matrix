package remotefs

import (
	"io"
	"os"
	"path/filepath"
	"testing"
	"time"

	"github.com/pkg/sftp"
)

// newTestClient runs an in-process SFTP server (serving the local filesystem) over pipes.
func newTestClient(t *testing.T) backend {
	t.Helper()
	cr, sw := io.Pipe()
	sr, cw := io.Pipe()
	server, err := sftp.NewServer(struct {
		io.Reader
		io.WriteCloser
	}{sr, sw})
	if err != nil {
		t.Fatal(err)
	}
	go server.Serve()
	client, err := sftp.NewClientPipe(cr, cw)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() {
		// Closing the pipes unblocks both read loops before the clients are closed.
		cw.Close()
		sw.Close()
		client.Close()
		server.Close()
	})
	return sftpBackend{client}
}

func TestListDirSortsDirsFirst(t *testing.T) {
	c := newTestClient(t)
	dir := t.TempDir()
	must(t, os.WriteFile(filepath.Join(dir, "b.txt"), []byte("b"), 0o644))
	must(t, os.WriteFile(filepath.Join(dir, "A.txt"), []byte("a"), 0o644))
	must(t, os.Mkdir(filepath.Join(dir, "zdir"), 0o755))
	must(t, os.Mkdir(filepath.Join(dir, ".git"), 0o755)) // not listed
	must(t, os.Symlink(filepath.Join(dir, "zdir"), filepath.Join(dir, "link")))

	entries, err := listDir(c, dir)
	if err != nil {
		t.Fatal(err)
	}
	var names []string
	for _, e := range entries {
		names = append(names, e.Name)
	}
	want := []string{"link", "zdir", "A.txt", "b.txt"}
	if len(names) != len(want) {
		t.Fatalf("got %v, want %v", names, want)
	}
	for i := range want {
		if names[i] != want[i] {
			t.Fatalf("got %v, want %v", names, want)
		}
	}
	if !entries[0].IsSymlink || !entries[0].IsDir {
		t.Fatalf("symlink to dir not detected: %+v", entries[0])
	}
}

func TestReadFileDetectsBinary(t *testing.T) {
	c := newTestClient(t)
	dir := t.TempDir()
	text := filepath.Join(dir, "t.go")
	bin := filepath.Join(dir, "b.bin")
	must(t, os.WriteFile(text, []byte("package main\n"), 0o644))
	must(t, os.WriteFile(bin, []byte{0x7f, 'E', 'L', 'F', 0, 1}, 0o644))

	fc, err := readFile(c, text)
	if err != nil || fc.Binary || fc.Content != "package main\n" {
		t.Fatalf("text read: %+v %v", fc, err)
	}
	fc, err = readFile(c, bin)
	if err != nil || !fc.Binary || fc.Content != "" {
		t.Fatalf("binary read: %+v %v", fc, err)
	}
}

func TestWriteFileAtomicPreservesModeAndDetectsConflict(t *testing.T) {
	c := newTestClient(t)
	dir := t.TempDir()
	p := filepath.Join(dir, "script.sh")
	must(t, os.WriteFile(p, []byte("echo 1\n"), 0o755))

	fc, err := readFile(c, p)
	if err != nil {
		t.Fatal(err)
	}
	res, err := writeFile(c, p, []byte("echo 2\n"), fc.Mtime)
	if err != nil || res.Conflict {
		t.Fatalf("write: %+v %v", res, err)
	}
	got, _ := os.ReadFile(p)
	if string(got) != "echo 2\n" {
		t.Fatalf("content = %q", got)
	}
	st, _ := os.Stat(p)
	if st.Mode().Perm() != 0o755 {
		t.Fatalf("mode = %v, want 0755", st.Mode().Perm())
	}
	// No temp files left behind.
	files, _ := os.ReadDir(dir)
	if len(files) != 1 {
		t.Fatalf("leftover files: %v", files)
	}

	// Someone else modifies the file: the stale mtime must be rejected.
	future := time.Now().Add(time.Hour)
	must(t, os.Chtimes(p, future, future))
	res, err = writeFile(c, p, []byte("echo 3\n"), fc.Mtime)
	if err != nil || !res.Conflict {
		t.Fatalf("expected conflict, got %+v %v", res, err)
	}
	got, _ = os.ReadFile(p)
	if string(got) != "echo 2\n" {
		t.Fatalf("conflicting write modified file: %q", got)
	}

	// Force overwrite with expectedMtime 0.
	if res, err = writeFile(c, p, []byte("echo 4\n"), 0); err != nil || res.Conflict {
		t.Fatalf("forced write: %+v %v", res, err)
	}
}

func TestWriteFileThroughSymlinkKeepsLink(t *testing.T) {
	c := newTestClient(t)
	dir := t.TempDir()
	target := filepath.Join(dir, "real.txt")
	link := filepath.Join(dir, "link.txt")
	must(t, os.WriteFile(target, []byte("old"), 0o644))
	must(t, os.Symlink(target, link))

	if _, err := writeFile(c, link, []byte("new"), 0); err != nil {
		t.Fatal(err)
	}
	if fi, _ := os.Lstat(link); fi.Mode()&os.ModeSymlink == 0 {
		t.Fatal("symlink was replaced by a regular file")
	}
	if got, _ := os.ReadFile(target); string(got) != "new" {
		t.Fatalf("target content = %q", got)
	}
}

func TestResolveDir(t *testing.T) {
	c := newTestClient(t)
	dir := t.TempDir()
	must(t, os.WriteFile(filepath.Join(dir, "f"), nil, 0o644))
	got, err := resolveDir(c, dir+"/./")
	if err != nil {
		t.Fatal(err)
	}
	want := filepath.Clean(dir) // the in-process server's realpath only cleans
	if got != want {
		t.Fatalf("got %q want %q", got, want)
	}
	if _, err := resolveDir(c, filepath.Join(dir, "f")); err == nil {
		t.Fatal("expected error for file")
	}
}

func must(t *testing.T, err error) {
	t.Helper()
	if err != nil {
		t.Fatal(err)
	}
}
