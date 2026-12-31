package resources

import (
	"context"
	"errors"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/vaclovas2020/matrix/internal/shell"
	"github.com/vaclovas2020/matrix/internal/sshconn"
	"github.com/vaclovas2020/matrix/internal/testsshd"
	"golang.org/x/crypto/ssh/knownhosts"
)

// fake is a service whose machines answer what the test says, at the time it says.
type fake struct {
	*Service
	asked   []string
	emitted []Usage
	answer  func() (string, error)
	clock   time.Time
}

func newFake() *fake {
	reg := sshconn.NewRegistry()
	f := &fake{Service: NewService(reg, shell.NewService(reg)), clock: time.UnixMilli(1_000_000)}
	f.answer = func() (string, error) { return linuxOutput, nil }
	f.run = func(_ context.Context, connID string, opts shell.RunOptions) (shell.Result, error) {
		f.asked = append(f.asked, connID)
		out, err := f.answer()
		return shell.Result{Stdout: out}, err
	}
	f.emit = func(u Usage) { f.emitted = append(f.emitted, u) }
	f.now = func() time.Time { return f.clock }
	return f
}

func (f *fake) read(t *testing.T) Usage {
	t.Helper()
	u, err := f.Read(context.Background(), "local")
	if err != nil {
		t.Fatal(err)
	}
	return u
}

func TestReadIsShared(t *testing.T) {
	f := newFake()
	first := f.read(t)
	if len(first.Samples) != 1 || first.Machine != "local" || first.Samples[0].Time != 1_000_000 || first.Samples[0].Cores != 2 {
		t.Fatalf("got %+v", first)
	}
	// Another window asks a moment later, and gets the same.
	f.clock = f.clock.Add(time.Second)
	if again := f.read(t); len(again.Samples) != 1 || again.Samples[0] != first.Samples[0] {
		t.Errorf("got %+v", again)
	}
	if len(f.asked) != 1 || len(f.emitted) != 1 {
		t.Errorf("asked %v, emitted %d", f.asked, len(f.emitted))
	}
	f.clock = f.clock.Add(freshFor)
	if later := f.read(t); len(later.Samples) != 2 || len(f.asked) != 2 {
		t.Errorf("got %+v after asking %v", later, f.asked)
	}
	// Every window hears of each new reading, with those before it.
	if len(f.emitted) != 2 || len(f.emitted[1].Samples) != 2 || len(first.Samples) != 1 {
		t.Errorf("emitted %+v", f.emitted)
	}
}

func TestReadAtTheSameTime(t *testing.T) {
	f := newFake()
	var wg sync.WaitGroup
	for range 5 {
		wg.Go(func() {
			if u, err := f.Read(context.Background(), "local"); err != nil || len(u.Samples) != 1 {
				t.Errorf("got %+v, %v", u, err)
			}
		})
	}
	wg.Wait()
	if len(f.asked) != 1 {
		t.Errorf("asked %d times", len(f.asked))
	}
}

func TestReadKeepsTheLastMinutes(t *testing.T) {
	f := newFake()
	f.read(t)
	f.clock = f.clock.Add(keepFor - time.Second)
	f.read(t)
	f.clock = f.clock.Add(2 * time.Second)
	if u := f.read(t); len(u.Samples) != 2 || u.Samples[0].Time != f.clock.Add(-2*time.Second).UnixMilli() {
		t.Errorf("got %+v", u)
	}
}

func TestReadFails(t *testing.T) {
	f := newFake()
	f.answer = func() (string, error) { return "", errors.New("sh took too long and was stopped") }
	if _, err := f.Read(context.Background(), "local"); err == nil || !strings.Contains(err.Error(), "took too long") {
		t.Errorf("got %v", err)
	}
	f.answer = func() (string, error) { return "system Linux\n", nil }
	if _, err := f.Read(context.Background(), "local"); !errors.Is(err, errUnread) {
		t.Errorf("got %v", err)
	}
	f.answer = func() (string, error) { return "system FreeBSD\n", nil }
	if u := f.read(t); !strings.Contains(u.Unsupported, "FreeBSD") || u.Samples == nil {
		t.Errorf("got %+v", u)
	}
	if _, err := f.Read(context.Background(), "gone"); err == nil || !strings.Contains(err.Error(), "not connected") {
		t.Errorf("got %v", err)
	}
	if len(f.emitted) != 0 || len(f.asked) != 3 {
		t.Errorf("emitted %+v after asking %v", f.emitted, f.asked)
	}
	// A failure isn't kept: the next window to ask has the machine read.
	f.answer = func() (string, error) { return linuxOutput, nil }
	if u := f.read(t); len(u.Samples) != 1 {
		t.Errorf("got %+v", u)
	}
}

// checkReal reads the machine the test runs on, with the real script.
func checkReal(t *testing.T, s *Service, connID string) Usage {
	t.Helper()
	u, err := s.Read(context.Background(), connID)
	if err != nil {
		t.Fatal(err)
	}
	if len(u.Samples) != 1 {
		t.Fatalf("got %+v", u)
	}
	if r := u.Samples[0]; r.Cores < 1 || r.MemTotal < 1<<20 || r.MemUsed <= 0 || r.MemUsed > r.MemTotal {
		t.Errorf("got %+v", r)
	}
	return u
}

func TestReadThisMachine(t *testing.T) {
	t.Setenv("SHELL", "/bin/sh")
	t.Setenv("HOME", t.TempDir())
	reg := sshconn.NewRegistry()
	checkReal(t, NewService(reg, shell.NewService(reg)), "local")
}

// Two windows on the same host have a connection each, and share its readings.
func TestReadHost(t *testing.T) {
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
	connect := func() string {
		t.Helper()
		res := ssh.Connect(context.Background(), sshconn.ConnectRequest{Host: "127.0.0.1", Port: srv.Port, User: "alice", Password: "pw"})
		if res.Connection == nil {
			t.Fatalf("connect: %+v", res)
		}
		return res.Connection.ID
	}
	s := NewService(reg, shell.NewService(reg))
	first := checkReal(t, s, connect())
	if !strings.Contains(first.Machine, "alice@127.0.0.1:") {
		t.Errorf("machine: got %q", first.Machine)
	}
	if second := checkReal(t, s, connect()); second.Machine != first.Machine || second.Samples[0] != first.Samples[0] {
		t.Errorf("got %+v, want %+v", second, first)
	}
}
