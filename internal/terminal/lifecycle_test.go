package terminal

import (
	"context"
	"encoding/base64"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/vaclovas2020/matrix/internal/sshconn"
	"github.com/vaclovas2020/matrix/internal/testsshd"
	"github.com/vaclovas2020/matrix/internal/window"
	"golang.org/x/crypto/ssh/knownhosts"
)

// recorder collects a service's events.
type recorder struct {
	mu     sync.Mutex
	out    strings.Builder
	exited chan ExitEvent
}

func newRecorder(s *Service) *recorder {
	r := &recorder{exited: make(chan ExitEvent, 8)}
	s.emit = func(_ window.Target, name string, data any) {
		switch ev := data.(type) {
		case DataEvent:
			b, _ := base64.StdEncoding.DecodeString(ev.Data)
			r.mu.Lock()
			r.out.Write(b)
			r.mu.Unlock()
		case ExitEvent:
			r.exited <- ev
		}
	}
	return r
}

func (r *recorder) output() string {
	r.mu.Lock()
	defer r.mu.Unlock()
	return r.out.String()
}

func (r *recorder) waitFor(t *testing.T, text string) {
	t.Helper()
	deadline := time.Now().Add(10 * time.Second)
	for !strings.Contains(r.output(), text) {
		if time.Now().After(deadline) {
			t.Fatalf("output never had %q:\n%s", text, r.output())
		}
		time.Sleep(20 * time.Millisecond)
	}
}

func (r *recorder) exit(t *testing.T) ExitEvent {
	t.Helper()
	select {
	case ev := <-r.exited:
		return ev
	case <-time.After(10 * time.Second):
		t.Fatalf("terminal did not exit:\n%s", r.output())
		return ExitEvent{}
	}
}

func TestOpenErrors(t *testing.T) {
	t.Setenv("SHELL", "/bin/sh")
	s := NewService(sshconn.NewRegistry())
	r := newRecorder(s)
	t.Cleanup(func() { _ = s.ServiceShutdown() })

	if err := s.Open(context.Background(), OpenOptions{Kind: "local"}); err == nil {
		t.Error("opened a terminal without an id")
	}
	if err := s.Open(context.Background(), OpenOptions{ID: "x", Kind: "telnet"}); err == nil || !strings.Contains(err.Error(), "unknown terminal kind") {
		t.Errorf("unknown kind: %v", err)
	}
	if err := s.Open(context.Background(), OpenOptions{ID: "x", Kind: "remote", ConnID: "closed"}); err == nil {
		t.Error("opened a remote terminal without a connection")
	}

	if err := s.Open(context.Background(), OpenOptions{ID: "t1", Kind: "local"}); err != nil {
		t.Fatal(err)
	}
	if err := s.Open(context.Background(), OpenOptions{ID: "t1", Kind: "local"}); err == nil || !strings.Contains(err.Error(), "already exists") {
		t.Errorf("duplicate id: %v", err)
	}
	s.Close("t1")
	if ev := r.exit(t); ev.ID != "t1" {
		t.Fatalf("exit for %q, want t1", ev.ID)
	}

	t.Setenv("SHELL", filepath.Join(t.TempDir(), "no-such-shell"))
	if err := s.Open(context.Background(), OpenOptions{ID: "t2", Kind: "local"}); err == nil {
		t.Error("started a shell that doesn't exist")
	}
}

func TestLocalResizeAndClose(t *testing.T) {
	t.Setenv("SHELL", "/bin/sh")
	s := NewService(nil)
	r := newRecorder(s)

	if err := s.Open(context.Background(), OpenOptions{ID: "t1", Kind: "local", Cwd: t.TempDir()}); err != nil {
		t.Fatal(err)
	}
	// A zero size, as from a hidden tab, is ignored.
	if err := s.Resize("t1", 0, 10); err != nil {
		t.Fatal(err)
	}
	if err := s.Resize("t1", 91, 17); err != nil {
		t.Fatal(err)
	}
	if err := s.Write("t1", "stty size\r"); err != nil {
		t.Fatal(err)
	}
	r.waitFor(t, "17 91")
	// A size for a terminal that isn't open is dropped without an error, which Wails
	// would only log.
	if err := s.Resize("missing", 80, 24); err != nil {
		t.Errorf("resizing a terminal that isn't open: %v", err)
	}
	if err := s.Write("missing", "x"); err != nil {
		t.Errorf("writing to a terminal that isn't open: %v", err)
	}

	s.Close("t1")
	s.Close("t1") // closing again does nothing
	if ev := r.exit(t); ev.ID != "t1" {
		t.Fatalf("exit for %q, want t1", ev.ID)
	}
}

func TestShutdownClosesEveryTerminal(t *testing.T) {
	t.Setenv("SHELL", "/bin/sh")
	s := NewService(nil)
	r := newRecorder(s)
	for _, id := range []string{"a", "b"} {
		if err := s.Open(context.Background(), OpenOptions{ID: id, Kind: "local", Cwd: t.TempDir()}); err != nil {
			t.Fatal(err)
		}
	}
	if err := s.ServiceShutdown(); err != nil {
		t.Fatal(err)
	}
	ids := []string{r.exit(t).ID, r.exit(t).ID}
	slices.Sort(ids)
	if !slices.Equal(ids, []string{"a", "b"}) {
		t.Fatalf("exits for %v, want a and b", ids)
	}
	if _, ok := s.get("a"); ok {
		t.Fatal("a terminal is still open after shutdown")
	}
}

func TestLocalShellStartsInHomeWithoutAFolder(t *testing.T) {
	t.Setenv("SHELL", "/bin/sh")
	home := t.TempDir()
	t.Setenv("HOME", home)
	home, err := filepath.EvalSymlinks(home)
	if err != nil {
		t.Fatal(err)
	}
	file := filepath.Join(t.TempDir(), "file")
	if err := os.WriteFile(file, nil, 0o644); err != nil {
		t.Fatal(err)
	}
	for _, cwd := range []string{"", filepath.Join(home, "missing"), file} {
		s := NewService(nil)
		r := newRecorder(s)
		if err := s.Open(context.Background(), OpenOptions{ID: "t", Kind: "local", Cwd: cwd, Command: "echo at=$(pwd -P)"}); err != nil {
			t.Fatal(err)
		}
		r.exit(t)
		if !strings.Contains(r.output(), "at="+home) {
			t.Errorf("cwd %q: shell didn't start in home %s:\n%s", cwd, home, r.output())
		}
	}
}

func TestTerminalEnvKeepsTheUsersLocale(t *testing.T) {
	env := terminalEnv([]string{"LC_ALL=de_DE.UTF-8", "TERM=dumb", "PATH=/bin"})
	want := []string{"LC_ALL=de_DE.UTF-8", "PATH=/bin", "TERM=xterm-256color", "COLORTERM=truecolor", "TERM_PROGRAM=matrix"}
	if !slices.Equal(env, want) {
		t.Fatalf("env = %v, want %v", env, want)
	}
}

func TestDefaultEmitWithoutApp(t *testing.T) {
	NewService(nil).emit(nil, EventData, DataEvent{}) // no app: dropped without a panic
}

// connectRemote opens an SSH connection to a test server, as the app does.
func connectRemote(t *testing.T) (*sshconn.Registry, string) {
	t.Helper()
	home := t.TempDir()
	t.Setenv("HOME", home)
	t.Setenv("SSH_AUTH_SOCK", "")
	srv := testsshd.Start(t, "alice", "pw")
	if err := os.MkdirAll(filepath.Join(home, ".ssh"), 0o700); err != nil {
		t.Fatal(err)
	}
	line := knownhosts.Line([]string{knownhosts.Normalize(srv.Addr)}, srv.HostKey)
	if err := os.WriteFile(filepath.Join(home, ".ssh", "known_hosts"), []byte(line+"\n"), 0o600); err != nil {
		t.Fatal(err)
	}
	reg := sshconn.NewRegistry()
	ssh := sshconn.NewService(reg)
	t.Cleanup(func() { _ = ssh.ServiceShutdown() })
	res := ssh.Connect(context.Background(), sshconn.ConnectRequest{Host: "127.0.0.1", Port: srv.Port, User: "alice", Password: "pw"})
	if res.Connection == nil {
		t.Fatalf("connect: %+v", res)
	}
	return reg, res.Connection.ID
}

func TestRemoteShellWithoutFolderAndClose(t *testing.T) {
	reg, id := connectRemote(t)
	s := NewService(reg)
	r := newRecorder(s)
	if err := s.Open(context.Background(), OpenOptions{ID: "r1", Kind: "remote", ConnID: id}); err != nil {
		t.Fatal(err)
	}
	if err := s.Write("r1", "echo remote-$((1+1))\r"); err != nil {
		t.Fatal(err)
	}
	r.waitFor(t, "remote-2")
	s.Close("r1")
	if ev := r.exit(t); ev.ID != "r1" {
		t.Fatalf("exit for %q, want r1", ev.ID)
	}
}

func TestRemoteShellOnClosedConnection(t *testing.T) {
	reg, id := connectRemote(t)
	c, err := reg.Get(id)
	if err != nil {
		t.Fatal(err)
	}
	_ = c.Client.Close()
	s := NewService(reg)
	if err := s.Open(context.Background(), OpenOptions{ID: "r1", Kind: "remote", ConnID: id}); err == nil {
		t.Fatal("opened a shell on a closed connection")
	}
}
