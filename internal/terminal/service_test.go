package terminal

import (
	"context"
	"encoding/base64"
	"os/exec"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/vaclovas2020/matrix/internal/window"
	"golang.org/x/crypto/ssh"
)

func TestLocalTerminalEchoAndExit(t *testing.T) {
	t.Setenv("SHELL", "/bin/sh")

	var mu sync.Mutex
	var out strings.Builder
	exited := make(chan ExitEvent, 1)

	s := NewService(nil)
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

	err := s.Open(context.Background(), OpenOptions{ID: "t1", Kind: "local", Cwd: t.TempDir(), Cols: 100, Rows: 30,
		Command: "echo hello-$((40+2)); stty size; echo $TERM"})
	if err != nil {
		t.Fatal(err)
	}
	select {
	case ev := <-exited:
		if ev.Unexpected {
			t.Fatalf("plain exit reported as unexpected: %+v", ev)
		}
	case <-time.After(10 * time.Second):
		t.Fatal("terminal did not exit")
	}
	mu.Lock()
	got := out.String()
	mu.Unlock()
	for _, want := range []string{"hello-42", "30 100", "xterm-256color"} {
		if !strings.Contains(got, want) {
			t.Fatalf("output missing %q:\n%s", want, got)
		}
	}
	if _, ok := s.get("t1"); ok {
		t.Fatal("the terminal is still open after it exited")
	}
	if err := s.Write("t1", "x"); err != nil {
		t.Fatalf("writing to a terminal that ended: %v", err)
	}
}

// A command that fails ends its terminal too, but as an unexpected exit, so the tab stays
// open to show why, however long the command ran.
func TestFailedCommandExitsUnexpectedly(t *testing.T) {
	t.Setenv("SHELL", "/bin/sh")
	exited := make(chan ExitEvent, 1)
	s := NewService(nil)
	s.emit = func(_ window.Target, name string, data any) {
		if ev, ok := data.(ExitEvent); ok {
			exited <- ev
		}
	}
	if err := s.Open(context.Background(), OpenOptions{ID: "t1", Kind: "local", Cwd: t.TempDir(), Command: "sleep 3; false"}); err != nil {
		t.Fatal(err)
	}
	select {
	case ev := <-exited:
		if !ev.Unexpected || ev.Error != "exit status 1" {
			t.Fatalf("failed command should exit unexpectedly with its status: %+v", ev)
		}
	case <-time.After(15 * time.Second):
		t.Fatal("terminal did not exit when its command failed")
	}
}

func TestCommandLine(t *testing.T) {
	if got := commandLine("claude"); got != "claude; exit\r" {
		t.Fatalf("got %q", got)
	}
}

func TestUnexpectedExit(t *testing.T) {
	run := func(script string) error { return exec.Command("/bin/sh", "-c", script).Run() }
	for _, tc := range []struct {
		name string
		err  error
		ran  time.Duration
		want bool
	}{
		{"clean", nil, 0, false},
		{"status of last command", run("exit 130"), time.Minute, false},
		{"failed start", run("exit 1"), 100 * time.Millisecond, true},
		{"killed", run("kill -9 $$"), time.Minute, true},
		{"remote status", &ssh.ExitError{}, time.Minute, false},
		{"connection lost", &ssh.ExitMissingError{}, time.Minute, true},
	} {
		if got := unexpectedExit(tc.err, tc.ran); got != tc.want {
			t.Errorf("%s (%v): got %v, want %v", tc.name, tc.err, got, tc.want)
		}
	}
}
