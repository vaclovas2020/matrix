package sshconn

import (
	"context"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"sync/atomic"
	"testing"

	"github.com/vaclovas2020/matrix/internal/testsshd"
	"github.com/vaclovas2020/matrix/internal/window"
	"golang.org/x/crypto/ssh"
	"golang.org/x/crypto/ssh/knownhosts"
)

func isolateHome(t *testing.T) string {
	home := t.TempDir()
	t.Setenv("HOME", home)
	t.Setenv("SSH_AUTH_SOCK", "")
	if err := os.MkdirAll(filepath.Join(home, ".ssh"), 0o700); err != nil {
		t.Fatal(err)
	}
	// Leave the machine's own /etc/ssh/ssh_config out of the tests.
	old := systemConfigPath
	systemConfigPath = filepath.Join(home, "no-system-config")
	t.Cleanup(func() { systemConfigPath = old })
	return home
}

func TestConnectPasswordHostKeyAndSFTP(t *testing.T) {
	home := isolateHome(t)
	srv := testsshd.Start(t, "alice", "s3cret")
	svc := NewService(NewRegistry())
	t.Cleanup(func() { _ = svc.ServiceShutdown() })

	var prompts atomic.Int32
	emit = func(_ window.Target, name string, data any) {
		if p, ok := data.(HostKeyPrompt); ok && name == EventHostKey {
			prompts.Add(1)
			if p.Fingerprint != ssh.FingerprintSHA256(srv.HostKey) {
				t.Errorf("fingerprint %s, want %s", p.Fingerprint, ssh.FingerprintSHA256(srv.HostKey))
			}
			go svc.ConfirmHostKey(p.RequestID, true)
		}
	}

	// No password yet: the UI must be asked for one.
	res := svc.Connect(context.Background(), ConnectRequest{Host: "127.0.0.1", Port: srv.Port, User: "alice"})
	if !res.NeedPassword || res.Connection != nil {
		t.Fatalf("expected NeedPassword, got %+v", res)
	}

	// "user@host:port" form with password.
	res = svc.Connect(context.Background(), ConnectRequest{Host: "alice@" + srv.Addr, Password: "s3cret"})
	if res.Connection == nil {
		t.Fatalf("connect failed: %+v", res)
	}
	if got := prompts.Load(); got != 1 {
		t.Fatalf("host key prompts = %d, want 1", got)
	}
	kh, _ := os.ReadFile(filepath.Join(home, ".ssh", "known_hosts"))
	if !strings.Contains(string(kh), "[127.0.0.1]:"+strconv.Itoa(srv.Port)) {
		t.Fatalf("known_hosts not updated: %q", kh)
	}

	// SFTP works through the registry.
	c, err := svc.reg.Get(res.Connection.ID)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := c.SFTP.Stat(home); err != nil {
		t.Fatalf("sftp stat: %v", err)
	}

	// Second connection: host is now known, no prompt.
	res2 := svc.Connect(context.Background(), ConnectRequest{Host: "127.0.0.1", Port: srv.Port, User: "alice", Password: "s3cret"})
	if res2.Connection == nil || prompts.Load() != 1 {
		t.Fatalf("second connect: %+v prompts=%d", res2, prompts.Load())
	}
	if n := len(svc.Connections()); n != 2 {
		t.Fatalf("connections = %d, want 2", n)
	}

	svc.Disconnect(res.Connection.ID)
	if _, err := svc.reg.Get(res.Connection.ID); err == nil {
		t.Fatal("connection still registered after Disconnect")
	}

	// Wrong password is reported and the user is asked again.
	bad := svc.Connect(context.Background(), ConnectRequest{Host: "127.0.0.1", Port: srv.Port, User: "alice", Password: "nope"})
	if !bad.NeedPassword || bad.Error == "" {
		t.Fatalf("expected auth failure, got %+v", bad)
	}
}

func TestHostKeyMismatchIsRejected(t *testing.T) {
	home := isolateHome(t)
	srv := testsshd.Start(t, "bob", "pw")
	svc := NewService(NewRegistry())
	emit = func(window.Target, string, any) { t.Error("must not prompt on a key mismatch") }

	other := testsshd.Start(t, "x", "y") // just to get a different host key
	line := knownhosts.Line([]string{knownhosts.Normalize(srv.Addr)}, other.HostKey)
	if err := os.WriteFile(filepath.Join(home, ".ssh", "known_hosts"), []byte(line+"\n"), 0o600); err != nil {
		t.Fatal(err)
	}
	res := svc.Connect(context.Background(), ConnectRequest{Host: "127.0.0.1", Port: srv.Port, User: "bob", Password: "pw"})
	if res.Connection != nil || !strings.Contains(res.Error, "MISMATCH") {
		t.Fatalf("expected mismatch error, got %+v", res)
	}
}

func TestRejectedHostKey(t *testing.T) {
	isolateHome(t)
	srv := testsshd.Start(t, "bob", "pw")
	svc := NewService(NewRegistry())
	emit = func(_ window.Target, name string, data any) {
		if p, ok := data.(HostKeyPrompt); ok {
			go svc.ConfirmHostKey(p.RequestID, false)
		}
	}
	res := svc.Connect(context.Background(), ConnectRequest{Host: "127.0.0.1", Port: srv.Port, User: "bob", Password: "pw"})
	if res.Connection != nil || !strings.Contains(res.Error, "not trusted") {
		t.Fatalf("expected untrusted error, got %+v", res)
	}
}

func TestShellQuote(t *testing.T) {
	if got := ShellQuote("/home/o'brien/my dir"); got != `'/home/o'\''brien/my dir'` {
		t.Fatalf("got %s", got)
	}
}
