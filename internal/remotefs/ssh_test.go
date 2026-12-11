package remotefs

import (
	"context"
	"os"
	"path/filepath"
	"testing"

	"github.com/vaclovas2020/matrix/internal/sshconn"
	"github.com/vaclovas2020/matrix/internal/testsshd"
	"golang.org/x/crypto/ssh/knownhosts"
)

// connect opens a real SSH connection to a test server, as the app does.
func connect(t *testing.T) (*Service, string) {
	t.Helper()
	home := t.TempDir()
	t.Setenv("HOME", home)
	t.Setenv("SSH_AUTH_SOCK", "")
	srv := testsshd.Start(t, "alice", "pw")
	must(t, os.MkdirAll(filepath.Join(home, ".ssh"), 0o700))
	line := knownhosts.Line([]string{knownhosts.Normalize(srv.Addr)}, srv.HostKey)
	must(t, os.WriteFile(filepath.Join(home, ".ssh", "known_hosts"), []byte(line+"\n"), 0o600))

	reg := sshconn.NewRegistry()
	ssh := sshconn.NewService(reg)
	t.Cleanup(func() { _ = ssh.ServiceShutdown() })
	res := ssh.Connect(context.Background(), sshconn.ConnectRequest{Host: "127.0.0.1", Port: srv.Port, User: "alice", Password: "pw"})
	if res.Connection == nil {
		t.Fatalf("connect: %+v", res)
	}
	return NewService(reg), res.Connection.ID
}

func TestServiceOverSSH(t *testing.T) {
	s, id := connect(t)
	dir := t.TempDir()
	p := filepath.Join(dir, "notes.txt")

	if home, err := s.Home(id); err != nil || home == "" {
		t.Fatalf("home: %q %v", home, err)
	}
	if got, err := s.ResolveDir(id, dir); err != nil || got != dir {
		t.Fatalf("resolve: %q %v", got, err)
	}
	must(t, s.CreateFile(id, p))
	res, err := s.WriteFile(id, p, "hello", 0)
	if err != nil || res.Conflict {
		t.Fatalf("write: %+v %v", res, err)
	}
	fc, err := s.ReadFile(id, p)
	if err != nil || fc.Content != "hello" {
		t.Fatalf("read: %+v %v", fc, err)
	}
	if _, err := s.ReadFile(id, filepath.Join(dir, "missing")); err == nil {
		t.Fatal("read a missing file")
	}
	must(t, s.Mkdir(id, filepath.Join(dir, "sub")))
	must(t, s.Rename(id, p, filepath.Join(dir, "sub", "moved.txt")))
	entries, err := s.ListDir(id, dir)
	if err != nil || len(entries) != 1 || entries[0].Name != "sub" {
		t.Fatalf("list: %+v %v", entries, err)
	}
	must(t, s.Delete(id, filepath.Join(dir, "sub")))
	if entries, _ := s.ListDir(id, dir); len(entries) != 0 {
		t.Fatalf("left after delete: %+v", entries)
	}
}

func TestSFTPBackendOpenMissingFile(t *testing.T) {
	c := newTestClient(t)
	if _, err := c.OpenFile(filepath.Join(t.TempDir(), "missing"), os.O_RDONLY); err == nil {
		t.Fatal("opened a missing file")
	}
}
