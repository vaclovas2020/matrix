package lsp

import (
	"context"
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/vaclovas2020/matrix/internal/sshconn"
	"github.com/vaclovas2020/matrix/internal/testsshd"
	"github.com/vaclovas2020/matrix/internal/window"
	"github.com/wailsapp/wails/v3/pkg/application"
	"golang.org/x/crypto/ssh/knownhosts"
)

// fakeArg makes the test binary act as a language server (see fakeServer).
const fakeArg = "fake-lsp"

func TestMain(m *testing.M) {
	if len(os.Args) > 2 && os.Args[1] == fakeArg {
		os.Exit(fakeServer(os.Args[2]))
	}
	os.Exit(m.Run())
}

// fakeServer sends back every message it gets, until its input ends. The message "crash"
// makes it fail; the modes change how it starts and ends:
//
//   - noise: prints text first, as a shell profile may
//   - stubborn: doesn't quit when its input ends
//   - flood: sends a message too big for the tests' limit, then waits
//   - cwd: sends its folder and PATH first
func fakeServer(mode string) int {
	switch mode {
	case "noise":
		fmt.Print("Welcome to the box!\nLast login: today ")
	case "flood":
		_, _ = os.Stdout.Write(frame(make([]byte, 2048)))
		time.Sleep(time.Hour)
	case "cwd":
		wd, _ := os.Getwd()
		_, _ = os.Stdout.Write(frame(fmt.Appendf(nil, "%q", wd+"|"+os.Getenv("PATH"))))
	}
	r := newReader(os.Stdin, maxMessage)
	for {
		msg, err := r.next()
		if err != nil {
			if mode == "stubborn" {
				time.Sleep(time.Hour)
			}
			return 0
		}
		if string(msg) == `"crash"` {
			fmt.Fprintln(os.Stderr, "boom")
			return 3
		}
		_, _ = os.Stdout.Write(frame(msg))
	}
}

// fakeWindow stands in for an app window; events are captured through emit instead.
type fakeWindow struct{ id uint }

func (w *fakeWindow) ID() uint                                    { return w.id }
func (w *fakeWindow) DispatchWailsEvent(*application.CustomEvent) {}

// recorder collects a service's events.
type recorder struct {
	messages chan MessageEvent
	exits    chan ExitEvent
	to       chan window.Target
}

func newService(t *testing.T, reg *sshconn.Registry) (*Service, *recorder) {
	t.Helper()
	s := NewService(reg)
	t.Cleanup(func() { _ = s.ServiceShutdown() })
	r := &recorder{messages: make(chan MessageEvent, 16), exits: make(chan ExitEvent, 4), to: make(chan window.Target, 32)}
	s.emit = func(to window.Target, _ string, data any) {
		r.to <- to
		switch ev := data.(type) {
		case MessageEvent:
			r.messages <- ev
		case ExitEvent:
			r.exits <- ev
		}
	}
	return s, r
}

func (r *recorder) message(t *testing.T) MessageEvent {
	t.Helper()
	select {
	case ev := <-r.messages:
		return ev
	case <-time.After(10 * time.Second):
		t.Fatal("no message from the server")
		return MessageEvent{}
	}
}

func (r *recorder) exit(t *testing.T) ExitEvent {
	t.Helper()
	select {
	case ev := <-r.exits:
		return ev
	case <-time.After(10 * time.Second):
		t.Fatal("the server did not end")
		return ExitEvent{}
	}
}

// fake is how a test starts the fake server.
func fake(t *testing.T, id, connID, mode string) StartOptions {
	t.Helper()
	exe, err := os.Executable()
	if err != nil {
		t.Fatal(err)
	}
	return StartOptions{ID: id, ConnID: connID, Root: t.TempDir(), Command: exe, Args: []string{fakeArg, mode}}
}

// localShell runs login shells with a profile of the test's own.
func localShell(t *testing.T) {
	t.Setenv("SHELL", "/bin/sh")
	t.Setenv("HOME", t.TempDir())
}

func TestLocalServerEchoesAndStops(t *testing.T) {
	localShell(t)
	s, r := newService(t, nil)
	win := &fakeWindow{id: 7}
	if err := s.start(win, fake(t, "a", "local", "noise")); err != nil {
		t.Fatal(err)
	}
	for _, msg := range []string{`{"id":1}`, `{"text":"ünïcode"}`} {
		if err := s.Send("a", msg); err != nil {
			t.Fatal(err)
		}
		if ev := r.message(t); ev.ID != "a" || ev.Message != msg {
			t.Fatalf("got %+v, want %s", ev, msg)
		}
		if to := <-r.to; to != win {
			t.Fatalf("message went to %v, want the window that started it", to)
		}
	}
	s.Stop("a")
	if ev := r.exit(t); ev.ID != "a" || ev.Code != 0 || ev.Error != "" {
		t.Fatalf("exit %+v, want a clean one", ev)
	}
	if err := s.Send("a", "{}"); err == nil || !strings.Contains(err.Error(), "not running") {
		t.Fatalf("sent to a stopped server: %v", err)
	}
	s.Stop("a") // stopping again changes nothing
}

func TestServerStartsInItsFolderWithPaths(t *testing.T) {
	localShell(t)
	s, r := newService(t, nil)
	opts := fake(t, "a", "local", "cwd")
	opts.Paths = []string{"~/bin", "$HOME/go/bin", " "}
	if err := s.start(nil, opts); err != nil {
		t.Fatal(err)
	}
	home := os.Getenv("HOME")
	checkFolderAndPath(t, r.message(t).Message, opts.Root, home+"/bin:"+home+"/go/bin:")
}

// checkFolderAndPath checks what the "cwd" fake server sent first.
func checkFolderAndPath(t *testing.T, got, root, path string) {
	t.Helper()
	dir, p, _ := strings.Cut(strings.Trim(got, `"`), "|")
	a, _ := filepath.EvalSymlinks(dir)
	b, _ := filepath.EvalSymlinks(root)
	if a != b || !strings.HasPrefix(p, path) {
		t.Fatalf("got %s, want folder %s and PATH starting with %s", got, root, path)
	}
}

func TestCrashReportsStatusAndErrors(t *testing.T) {
	localShell(t)
	s, r := newService(t, nil)
	if err := s.start(nil, fake(t, "a", "local", "echo")); err != nil {
		t.Fatal(err)
	}
	if err := s.Send("a", `"crash"`); err != nil {
		t.Fatal(err)
	}
	ev := r.exit(t)
	if ev.Code != 3 || !strings.HasPrefix(ev.Stderr, "boom") || ev.Error == "" {
		t.Fatalf("exit %+v, want status 3 and its error output", ev)
	}
}

func TestMissingCommandExitsWith127(t *testing.T) {
	localShell(t)
	s, r := newService(t, nil)
	if err := s.start(nil, StartOptions{ID: "a", ConnID: "local", Command: "matrix-no-such-server"}); err != nil {
		t.Fatal(err)
	}
	if ev := r.exit(t); ev.Code != 127 {
		t.Fatalf("exit %+v, want 127", ev)
	}
}

func TestStubbornServerIsKilled(t *testing.T) {
	localShell(t)
	s, r := newService(t, nil)
	s.grace = 50 * time.Millisecond
	if err := s.start(nil, fake(t, "a", "local", "stubborn")); err != nil {
		t.Fatal(err)
	}
	s.Stop("a")
	if ev := r.exit(t); ev.Code != -1 {
		t.Fatalf("exit %+v, want killed", ev)
	}
}

func TestOversizedMessageEndsServer(t *testing.T) {
	localShell(t)
	s, r := newService(t, nil)
	s.max = 1024
	if err := s.start(nil, fake(t, "a", "local", "flood")); err != nil {
		t.Fatal(err)
	}
	if ev := r.exit(t); !strings.Contains(ev.Error, "more than the 1024 allowed") {
		t.Fatalf("exit %+v, want the size error", ev)
	}
}

func TestWindowClosedStopsItsServers(t *testing.T) {
	localShell(t)
	s, r := newService(t, nil)
	if err := s.start(&fakeWindow{id: 1}, fake(t, "a", "local", "echo")); err != nil {
		t.Fatal(err)
	}
	if err := s.start(&fakeWindow{id: 2}, fake(t, "b", "local", "echo")); err != nil {
		t.Fatal(err)
	}
	s.WindowClosed(1)
	if ev := r.exit(t); ev.ID != "a" {
		t.Fatalf("exit for %q, want a", ev.ID)
	}
	if err := s.Send("b", "{}"); err != nil {
		t.Fatalf("another window's server was stopped: %v", err)
	}
	if ev := r.message(t); ev.ID != "b" {
		t.Fatalf("message from %q, want b", ev.ID)
	}
}

func TestShutdownKillsServers(t *testing.T) {
	localShell(t)
	s, r := newService(t, nil)
	if err := s.start(nil, fake(t, "a", "local", "stubborn")); err != nil {
		t.Fatal(err)
	}
	_ = s.ServiceShutdown()
	if ev := r.exit(t); ev.Code != -1 {
		t.Fatalf("exit %+v, want killed", ev)
	}
}

func TestStartErrors(t *testing.T) {
	localShell(t)
	s, _ := newService(t, sshconn.NewRegistry())
	ctx := context.Background()
	for _, tc := range []struct {
		opts StartOptions
		want string
	}{
		{StartOptions{ConnID: "local", Command: "x"}, "needs an id"},
		{StartOptions{ID: "a", ConnID: "local", Command: " "}, "needs a command"},
		{StartOptions{ID: "a", ConnID: "gone", Command: "x"}, "not connected"},
	} {
		if err := s.Start(ctx, tc.opts); err == nil || !strings.Contains(err.Error(), tc.want) {
			t.Errorf("Start(%+v) = %v, want %q", tc.opts, err, tc.want)
		}
	}
	if err := s.Start(ctx, fake(t, "a", "local", "echo")); err != nil {
		t.Fatal(err)
	}
	if err := s.Start(ctx, fake(t, "a", "local", "echo")); err == nil || !strings.Contains(err.Error(), "already running") {
		t.Errorf("started a second server with the same id: %v", err)
	}
}

func TestStartFailsWithoutShell(t *testing.T) {
	t.Setenv("SHELL", "/nonexistent/sh")
	s, _ := newService(t, nil)
	if err := s.start(nil, StartOptions{ID: "a", ConnID: "local", Command: "x"}); err == nil {
		t.Fatal("started without a shell")
	}
}

func TestWhichLocal(t *testing.T) {
	localShell(t)
	s, _ := newService(t, sshconn.NewRegistry())
	bin := filepath.Join(os.Getenv("HOME"), "tools")
	if err := os.MkdirAll(bin, 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(bin, "mytool"), []byte("#!/bin/sh\n"), 0o755); err != nil {
		t.Fatal(err)
	}
	// The profile's own output comes first.
	if err := os.WriteFile(filepath.Join(os.Getenv("HOME"), ".profile"), []byte("echo hello from the profile\n"), 0o644); err != nil {
		t.Fatal(err)
	}
	ctx := context.Background()
	got, err := s.Which(ctx, "local", "mytool", []string{"$HOME/tools"})
	if err != nil || got != filepath.Join(bin, "mytool") {
		t.Fatalf("Which = %q, %v", got, err)
	}
	if got, err := s.Which(ctx, "local", "mytool", nil); err != nil || got != "" {
		t.Fatalf("found a tool outside PATH: %q, %v", got, err)
	}
	if _, err := s.Which(ctx, "local", "", nil); err == nil {
		t.Fatal("looked for no command")
	}
	if _, err := s.Which(ctx, "gone", "sh", nil); err == nil {
		t.Fatal("looked on a connection that isn't there")
	}
	t.Setenv("SHELL", "/nonexistent/sh")
	if _, err := s.Which(ctx, "local", "sh", nil); err == nil {
		t.Fatal("looked without a shell")
	}
}

func TestWhichTimesOut(t *testing.T) {
	localShell(t)
	if err := os.WriteFile(filepath.Join(os.Getenv("HOME"), ".profile"), []byte("sleep 30\n"), 0o644); err != nil {
		t.Fatal(err)
	}
	s, _ := newService(t, nil)
	ctx, cancel := context.WithTimeout(context.Background(), 200*time.Millisecond)
	defer cancel()
	if _, err := s.Which(ctx, "local", "sh", nil); err == nil || !strings.Contains(err.Error(), "too long") {
		t.Fatalf("got %v, want a timeout", err)
	}
}

func TestScripts(t *testing.T) {
	got := startScript(StartOptions{Root: "/my dir", Command: "gopls", Args: []string{"-rpc.trace", "it's"}, Paths: []string{"~", "$HOME/go/bin", "a\"b`c$(d)"}})
	want := `PATH="$HOME":"$HOME/go/bin":"a\"b\` + "`" + `c\$(d)":"$PATH"; export PATH; cd '/my dir' && exec 'gopls' '-rpc.trace' 'it'\''s'`
	if got != want {
		t.Fatalf("got  %s\nwant %s", got, want)
	}
	if got := startScript(StartOptions{Command: "x"}); got != "exec 'x'" {
		t.Fatalf("got %s", got)
	}
	if got := whichScript("gopls", nil); got != "echo "+whichMarker+"; command -v 'gopls'" {
		t.Fatalf("got %s", got)
	}
}

func TestExitCode(t *testing.T) {
	if exitCode(nil) != 0 || exitCode(fmt.Errorf("lost")) != -1 {
		t.Fatal("wrong codes")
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

func TestRemoteServer(t *testing.T) {
	reg, id := connect(t)
	s, r := newService(t, reg)
	opts := fake(t, "r", id, "cwd")
	opts.Paths = []string{"$HOME/go/bin"}
	if err := s.Start(context.Background(), opts); err != nil {
		t.Fatal(err)
	}
	checkFolderAndPath(t, r.message(t).Message, opts.Root, os.Getenv("HOME")+"/go/bin:")
	if err := s.Send("r", `{"over":"ssh"}`); err != nil {
		t.Fatal(err)
	}
	if ev := r.message(t); ev.Message != `{"over":"ssh"}` {
		t.Fatalf("got %+v", ev)
	}
	if err := s.Send("r", `"crash"`); err != nil {
		t.Fatal(err)
	}
	if ev := r.exit(t); ev.Code != 3 || !strings.HasPrefix(ev.Stderr, "boom") {
		t.Fatalf("exit %+v, want status 3 and its error output", ev)
	}
}

func TestRemoteServerIsKilled(t *testing.T) {
	reg, id := connect(t)
	s, r := newService(t, reg)
	s.grace = 50 * time.Millisecond
	if err := s.Start(context.Background(), fake(t, "r", id, "stubborn")); err != nil {
		t.Fatal(err)
	}
	s.Stop("r")
	if ev := r.exit(t); ev.ID != "r" || ev.Code == 0 {
		t.Fatalf("exit %+v, want killed", ev)
	}
}

func TestRemoteWhich(t *testing.T) {
	reg, id := connect(t)
	s, _ := newService(t, reg)
	ctx := context.Background()
	if got, err := s.Which(ctx, id, "sh", nil); err != nil || !strings.HasSuffix(got, "/sh") {
		t.Fatalf("Which(sh) = %q, %v", got, err)
	}
	if got, err := s.Which(ctx, id, "matrix-no-such-server", nil); err != nil || got != "" {
		t.Fatalf("found a missing command: %q, %v", got, err)
	}
	c, _ := reg.Get(id)
	_ = c.Client.Close()
	if _, err := s.Which(ctx, id, "sh", nil); err == nil {
		t.Fatal("looked on a closed connection")
	}
	if err := s.Start(ctx, fake(t, "r", id, "echo")); err == nil {
		t.Fatal("started on a closed connection")
	}
}

func TestRemoteWhichTimesOut(t *testing.T) {
	reg, id := connect(t)
	if err := os.WriteFile(filepath.Join(os.Getenv("HOME"), ".profile"), []byte("sleep 30\n"), 0o644); err != nil {
		t.Fatal(err)
	}
	s, _ := newService(t, reg)
	ctx, cancel := context.WithTimeout(context.Background(), 200*time.Millisecond)
	defer cancel()
	if _, err := s.Which(ctx, id, "sh", nil); err == nil || !strings.Contains(err.Error(), "too long") {
		t.Fatalf("got %v, want a timeout", err)
	}
}
