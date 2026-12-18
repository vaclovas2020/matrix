package shell

import (
	"context"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/vaclovas2020/matrix/internal/sshconn"
	"github.com/vaclovas2020/matrix/internal/testsshd"
	"golang.org/x/crypto/ssh/knownhosts"
)

// localShell runs login shells with a profile of the test's own.
func localShell(t *testing.T) {
	t.Setenv("SHELL", "/bin/sh")
	t.Setenv("HOME", t.TempDir())
}

// profile makes the login shell run code first.
func profile(t *testing.T, code string) {
	t.Helper()
	if err := os.WriteFile(filepath.Join(os.Getenv("HOME"), ".profile"), []byte(code), 0o644); err != nil {
		t.Fatal(err)
	}
}

// connect opens an SSH connection to a test server, as the app does.
func connect(t *testing.T) (*sshconn.Registry, string) {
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

// checkRuns runs the same commands on the machine of connID.
func checkRuns(t *testing.T, s *Service, connID string) {
	t.Helper()
	ctx := context.Background()
	dir := t.TempDir()
	// The profile's own output comes first, on both streams.
	profile(t, "echo hello from the profile; echo and its errors >&2\n")

	res, err := s.Run(ctx, connID, RunOptions{Command: "sh", Args: []string{"-c", `pwd; echo "$1" >&2; cat; exit 3`, "sh", "it's"}, Dir: dir, Stdin: "input"})
	if err != nil {
		t.Fatal(err)
	}
	// macOS's temporary folders are behind a link.
	real, _ := filepath.EvalSymlinks(dir)
	if res.Code != 3 || (res.Stdout != dir+"\ninput" && res.Stdout != real+"\ninput") || res.Stderr != "it's\n" {
		t.Fatalf("got %+v", res)
	}

	res, err = s.Run(ctx, connID, RunOptions{Command: "matrix-no-such-command"})
	if err != nil || res.Code != 127 {
		t.Fatalf("missing command: %+v, %v", res, err)
	}

	res, err = s.Run(ctx, connID, RunOptions{Command: "true", Dir: filepath.Join(dir, "gone")})
	if err != nil || res.Code == 0 || res.Stderr == "" {
		t.Fatalf("missing folder: %+v, %v", res, err)
	}

	res, err = s.Run(ctx, connID, RunOptions{Command: "sh", Args: []string{"-c", "sleep 30"}, TimeoutMs: 200})
	if err == nil || err.Error() != "sh took too long and was stopped" {
		t.Fatalf("got %+v, %v, want a timeout", res, err)
	}
}

func TestRunLocal(t *testing.T) {
	localShell(t)
	s := NewService(sshconn.NewRegistry())
	checkRuns(t, s, "local")

	res, err := s.Run(context.Background(), "local", RunOptions{Command: "pwd"})
	if home, _ := filepath.EvalSymlinks(os.Getenv("HOME")); err != nil || strings.TrimSpace(res.Stdout) != home && strings.TrimSpace(res.Stdout) != os.Getenv("HOME") {
		t.Fatalf("without a folder: %+v, %v, want the home folder", res, err)
	}
}

func TestRunRemote(t *testing.T) {
	reg, id := connect(t)
	s := NewService(reg)
	checkRuns(t, s, id)

	c, _ := reg.Get(id)
	_ = c.Client.Close()
	if _, err := s.Run(context.Background(), id, RunOptions{Command: "true"}); err == nil {
		t.Fatal("ran on a closed connection")
	}
}

func TestRunErrors(t *testing.T) {
	localShell(t)
	s := NewService(sshconn.NewRegistry())
	ctx := context.Background()
	if _, err := s.Run(ctx, "local", RunOptions{Command: " "}); err == nil {
		t.Fatal("ran no command")
	}
	if _, err := s.Run(ctx, "gone", RunOptions{Command: "true"}); err == nil {
		t.Fatal("ran on a connection that isn't there")
	}
	t.Setenv("SHELL", "/nonexistent/sh")
	if _, err := s.Run(ctx, "local", RunOptions{Command: "true"}); err == nil {
		t.Fatal("ran without a shell")
	}
}

func TestRunWaitsLittleForBackgroundOutput(t *testing.T) {
	localShell(t)
	s := NewService(sshconn.NewRegistry())
	start := time.Now()
	// The child keeps the output open after the command ends.
	res, err := s.Run(context.Background(), "local", RunOptions{Command: "sh", Args: []string{"-c", "(sleep 5 &) ; echo done"}})
	if err != nil || res.Code != 0 || res.Stdout != "done\n" {
		t.Fatalf("got %+v, %v", res, err)
	}
	if time.Since(start) > 4*time.Second {
		t.Fatal("waited for the background child")
	}
}

func TestTimeout(t *testing.T) {
	for ms, want := range map[int]time.Duration{0: time.Minute, -5: time.Minute, 1500: 1500 * time.Millisecond, 60 * 60 * 1000: 10 * time.Minute} {
		if got := timeout(ms); got != want {
			t.Errorf("timeout(%d) = %v, want %v", ms, got, want)
		}
	}
}

func TestScript(t *testing.T) {
	got := script(RunOptions{Command: "docker", Args: []string{"ps", "--format", "{{json .}}"}, Dir: "/my dir"})
	want := "echo " + marker + "; echo " + marker + " >&2; cd '/my dir' && exec 'docker' 'ps' '--format' '{{json .}}'"
	if got != want {
		t.Fatalf("got  %s\nwant %s", got, want)
	}
	if got := afterMarker("no marker"); got != "no marker" {
		t.Fatalf("got %q", got)
	}
}

func TestCappedOutput(t *testing.T) {
	var c capped
	big := make([]byte, maxOutput-1)
	if n, _ := c.Write(big); n != len(big) {
		t.Fatal("short write")
	}
	if n, _ := c.Write([]byte("abc")); n != 3 || c.Len() != maxOutput {
		t.Fatalf("kept %d bytes", c.Len())
	}
	if n, _ := c.Write([]byte("more")); n != 4 || c.Len() != maxOutput {
		t.Fatalf("kept %d bytes", c.Len())
	}
}

func TestLoginShell(t *testing.T) {
	t.Setenv("SHELL", "")
	if LoginShell() != "/bin/zsh" {
		t.Fatal("no default shell")
	}
}
