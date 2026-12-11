package terminal

import (
	"context"
	"encoding/base64"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/vaclovas2020/matrix/internal/sshconn"
	"github.com/vaclovas2020/matrix/internal/testsshd"
	"github.com/vaclovas2020/matrix/internal/window"
	"golang.org/x/crypto/ssh/knownhosts"
)

func TestRemoteTerminalCwdSizeAndResize(t *testing.T) {
	home := t.TempDir()
	t.Setenv("HOME", home)
	t.Setenv("SSH_AUTH_SOCK", "")
	srv := testsshd.Start(t, "alice", "pw")
	// Pre-trust the host so Connect doesn't prompt.
	_ = os.MkdirAll(filepath.Join(home, ".ssh"), 0o700)
	line := knownhosts.Line([]string{knownhosts.Normalize(srv.Addr)}, srv.HostKey)
	if err := os.WriteFile(filepath.Join(home, ".ssh", "known_hosts"), []byte(line+"\n"), 0o600); err != nil {
		t.Fatal(err)
	}

	reg := sshconn.NewRegistry()
	sshSvc := sshconn.NewService(reg)
	t.Cleanup(func() { _ = sshSvc.ServiceShutdown() })
	res := sshSvc.Connect(context.Background(), sshconn.ConnectRequest{Host: "127.0.0.1", Port: srv.Port, User: "alice", Password: "pw"})
	if res.Connection == nil {
		t.Fatalf("connect: %+v", res)
	}

	var mu sync.Mutex
	var out strings.Builder
	exited := make(chan ExitEvent, 1)
	s := NewService(reg)
	s.emit = func(_ window.Target, name string, data any) {
		switch ev := data.(type) {
		case DataEvent:
			b, _ := base64.StdEncoding.DecodeString(ev.Data)
			mu.Lock()
			out.Write(b)
			mu.Unlock()
		case ExitEvent:
			exited <- ev
		}
	}
	output := func() string { mu.Lock(); defer mu.Unlock(); return out.String() }

	cwd := filepath.Join(t.TempDir(), "my project")
	_ = os.MkdirAll(cwd, 0o755)
	err := s.Open(context.Background(), OpenOptions{ID: "r1", Kind: "remote", ConnID: res.Connection.ID, Cwd: cwd, Cols: 100, Rows: 30,
		Command: `echo "cwd=$(pwd -P)"; stty size; echo "term=$TERM"; read x; stty size`})
	if err != nil {
		t.Fatal(err)
	}

	deadline := time.Now().Add(10 * time.Second)
	for !strings.Contains(output(), "term=xterm-256color") {
		if time.Now().After(deadline) {
			t.Fatalf("no output before resize:\n%s", output())
		}
		time.Sleep(20 * time.Millisecond)
	}
	if err := s.Resize("r1", 120, 40); err != nil {
		t.Fatal(err)
	}
	time.Sleep(100 * time.Millisecond)
	if err := s.Write("r1", "go\r"); err != nil {
		t.Fatal(err)
	}
	select {
	case ev := <-exited:
		if ev.Unexpected {
			t.Fatalf("plain exit reported as unexpected: %+v", ev)
		}
	case <-time.After(10 * time.Second):
		t.Fatalf("remote terminal did not exit:\n%s", output())
	}
	got := output()
	realCwd, _ := filepath.EvalSymlinks(cwd)
	for _, want := range []string{"cwd=" + realCwd, "30 100", "40 120"} {
		if !strings.Contains(got, want) {
			t.Fatalf("output missing %q:\n%s", want, got)
		}
	}
}
