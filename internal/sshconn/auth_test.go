package sshconn

import (
	"bytes"
	"context"
	"crypto/ed25519"
	"crypto/rand"
	"encoding/pem"
	"net"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"testing"
	"time"

	"github.com/vaclovas2020/matrix/internal/testsshd"
	"github.com/vaclovas2020/matrix/internal/window"
	"golang.org/x/crypto/ssh"
	"golang.org/x/crypto/ssh/agent"
	"golang.org/x/crypto/ssh/knownhosts"
)

// newKey returns a new ed25519 key and its OpenSSH private key file, encrypted
// when passphrase isn't "".
func newKey(t *testing.T, passphrase string) (ed25519.PrivateKey, ssh.PublicKey, []byte) {
	t.Helper()
	pub, priv, err := ed25519.GenerateKey(rand.Reader)
	if err != nil {
		t.Fatal(err)
	}
	var block *pem.Block
	if passphrase == "" {
		block, err = ssh.MarshalPrivateKey(priv, "")
	} else {
		block, err = ssh.MarshalPrivateKeyWithPassphrase(priv, "", []byte(passphrase))
	}
	if err != nil {
		t.Fatal(err)
	}
	sshPub, err := ssh.NewPublicKey(pub)
	if err != nil {
		t.Fatal(err)
	}
	return priv, sshPub, pem.EncodeToMemory(block)
}

// trust adds the servers' host keys to known_hosts, so no prompt is needed.
func trust(t *testing.T, home string, servers ...*testsshd.Server) {
	t.Helper()
	f, err := os.OpenFile(filepath.Join(home, ".ssh", "known_hosts"), os.O_CREATE|os.O_APPEND|os.O_WRONLY, 0o600)
	if err != nil {
		t.Fatal(err)
	}
	defer f.Close()
	for _, s := range servers {
		if _, err := f.WriteString(knownhosts.Line([]string{knownhosts.Normalize(s.Addr)}, s.HostKey) + "\n"); err != nil {
			t.Fatal(err)
		}
	}
}

func newTestService(t *testing.T) *Service {
	t.Helper()
	svc := NewService(NewRegistry())
	t.Cleanup(func() { _ = svc.ServiceShutdown() })
	emit = func(_ window.Target, name string, data any) {
		if name == EventHostKey {
			t.Errorf("unexpected host key prompt: %+v", data)
		}
	}
	return svc
}

func TestConnectWithDefaultKeyFile(t *testing.T) {
	home := isolateHome(t)
	_, pub, pemBytes := newKey(t, "")
	writeFile(t, filepath.Join(home, ".ssh", "id_ed25519"), string(pemBytes))
	writeFile(t, filepath.Join(home, ".ssh", "id_rsa"), "not a key") // skipped
	srv := testsshd.StartWith(t, testsshd.Options{User: "alice", AuthorizedKeys: []ssh.PublicKey{pub}})
	trust(t, home, srv)
	svc := newTestService(t)

	res := svc.Connect(context.Background(), ConnectRequest{Host: "127.0.0.1", Port: srv.Port, User: "alice"})
	if res.Connection == nil {
		t.Fatalf("connect failed: %+v", res)
	}
	if want := "alice@127.0.0.1:" + strconv.Itoa(srv.Port); res.Connection.Label != want {
		t.Errorf("label %q, want %q", res.Connection.Label, want)
	}
	if res.Connection.Home == "" {
		t.Error("home folder not set")
	}
}

func TestConnectWithEncryptedKey(t *testing.T) {
	home := isolateHome(t)
	_, pub, pemBytes := newKey(t, "open sesame")
	keyPath := filepath.Join(home, "keys", "work")
	writeFile(t, keyPath, string(pemBytes))
	srv := testsshd.StartWith(t, testsshd.Options{User: "alice", AuthorizedKeys: []ssh.PublicKey{pub}})
	trust(t, home, srv)
	svc := newTestService(t)
	req := ConnectRequest{Host: "127.0.0.1", Port: srv.Port, User: "alice", KeyPath: "~/keys/work"}

	// Without the passphrase the UI is asked for it, naming the key.
	if res := svc.Connect(context.Background(), req); res.NeedPassphrase != keyPath || res.Connection != nil {
		t.Fatalf("expected NeedPassphrase %q, got %+v", keyPath, res)
	}
	// A wrong passphrase falls back to asking for a password.
	req.Passphrase = "wrong"
	if res := svc.Connect(context.Background(), req); !res.NeedPassword || res.Connection != nil {
		t.Fatalf("expected NeedPassword, got %+v", res)
	}
	req.Passphrase = "open sesame"
	if res := svc.Connect(context.Background(), req); res.Connection == nil {
		t.Fatalf("connect failed: %+v", res)
	}
}

// serveAgent runs keyring as the ssh-agent at SSH_AUTH_SOCK.
func serveAgent(t *testing.T, keyring agent.Agent) {
	t.Helper()
	// A short folder: Unix socket paths are limited to about 100 bytes.
	dir, err := os.MkdirTemp("", "agent")
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { os.RemoveAll(dir) })
	sock := filepath.Join(dir, "s")
	ln, err := net.Listen("unix", sock)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { ln.Close() })
	go func() {
		for {
			c, err := ln.Accept()
			if err != nil {
				return
			}
			go func() { _ = agent.ServeAgent(keyring, c); c.Close() }()
		}
	}()
	t.Setenv("SSH_AUTH_SOCK", sock)
}

func TestConnectWithAgent(t *testing.T) {
	home := isolateHome(t)
	priv, pub, _ := newKey(t, "")
	keyring := agent.NewKeyring()
	if err := keyring.Add(agent.AddedKey{PrivateKey: priv}); err != nil {
		t.Fatal(err)
	}
	serveAgent(t, keyring)

	srv := testsshd.StartWith(t, testsshd.Options{User: "alice", AuthorizedKeys: []ssh.PublicKey{pub}})
	trust(t, home, srv)
	svc := newTestService(t)
	if res := svc.Connect(context.Background(), ConnectRequest{Host: "127.0.0.1", Port: srv.Port, User: "alice"}); res.Connection == nil {
		t.Fatalf("connect with the agent's key failed: %+v", res)
	}
}

func TestRememberPassphraseWithAgent(t *testing.T) {
	home := isolateHome(t)
	_, pub, pemBytes := newKey(t, "open sesame")
	keyPath := filepath.Join(home, "keys", "work")
	writeFile(t, keyPath, string(pemBytes))
	keyring := agent.NewKeyring()
	serveAgent(t, keyring)
	srv := testsshd.StartWith(t, testsshd.Options{User: "alice", AuthorizedKeys: []ssh.PublicKey{pub}})
	trust(t, home, srv)
	svc := newTestService(t)
	req := ConnectRequest{Host: "127.0.0.1", Port: srv.Port, User: "alice", KeyPath: "~/keys/work", Passphrase: "open sesame"}
	inAgent := func() []*agent.Key {
		t.Helper()
		keys, err := keyring.List()
		if err != nil {
			t.Fatal(err)
		}
		return keys
	}

	// Not asked to remember it: the agent isn't given the key.
	if res := svc.Connect(context.Background(), req); res.Connection == nil {
		t.Fatalf("connect failed: %+v", res)
	}
	if keys := inAgent(); len(keys) != 0 {
		t.Fatalf("agent has %d keys, want none", len(keys))
	}

	// A wrong passphrase gives the agent nothing either.
	wrong := req
	wrong.Passphrase, wrong.RememberPassphrase = "wrong", true
	if res := svc.Connect(context.Background(), wrong); res.Connection != nil {
		t.Fatalf("connected with a wrong passphrase: %+v", res)
	}
	if keys := inAgent(); len(keys) != 0 {
		t.Fatalf("agent has %d keys after a wrong passphrase, want none", len(keys))
	}

	req.RememberPassphrase = true
	if res := svc.Connect(context.Background(), req); res.Connection == nil {
		t.Fatalf("connect failed: %+v", res)
	}
	keys := inAgent()
	if len(keys) != 1 || keys[0].Comment != keyPath || !bytes.Equal(keys[0].Blob, pub.Marshal()) {
		t.Fatalf("agent has %v, want the key from %s", keys, keyPath)
	}

	// Next time the agent's key is used, without asking for the passphrase.
	req.Passphrase, req.RememberPassphrase = "", false
	if res := svc.Connect(context.Background(), req); res.Connection == nil {
		t.Fatalf("connect with the remembered key failed: %+v", res)
	}
}

func TestRememberKeysWithoutAnAgent(t *testing.T) {
	priv, _, _ := newKey(t, "")
	keys := []agent.AddedKey{{PrivateKey: priv, Comment: "k"}}
	rememberKeys(nil) // nothing to remember
	for _, sock := range []string{"", filepath.Join(t.TempDir(), "gone")} {
		t.Setenv("SSH_AUTH_SOCK", sock)
		rememberKeys(keys) // only logged
	}
	// An agent that refuses the key.
	keyring := agent.NewKeyring()
	if err := keyring.Lock([]byte("locked")); err != nil {
		t.Fatal(err)
	}
	serveAgent(t, keyring)
	rememberKeys(keys)
	if list, _ := keyring.List(); len(list) != 0 {
		t.Fatalf("a locked agent took %d keys", len(list))
	}
}

func TestUnlockKey(t *testing.T) {
	_, _, pemBytes := newKey(t, "pw")
	if _, _, err := unlockKey(pemBytes, ""); err == nil {
		t.Error("unlocked without a passphrase")
	}
	if _, _, err := unlockKey(pemBytes, "nope"); err == nil {
		t.Error("unlocked with a wrong passphrase")
	}
	signer, key, err := unlockKey(pemBytes, "pw")
	if err != nil || signer == nil || key == nil {
		t.Fatalf("unlockKey = %v, %v, %v", signer, key, err)
	}
}

func TestBuildAuthIgnoresMissingAgent(t *testing.T) {
	isolateHome(t)
	t.Setenv("SSH_AUTH_SOCK", filepath.Join(t.TempDir(), "gone"))
	auth := buildAuth(resolved{}, ConnectRequest{KeyPath: "/no/such/key"})
	defer auth.close()
	if len(auth.methods) != 0 || auth.needPassphrase != "" {
		t.Fatalf("got %d methods, need %q; want none", len(auth.methods), auth.needPassphrase)
	}
}

func TestConnectWithKeyboardInteractive(t *testing.T) {
	home := isolateHome(t)
	srv := testsshd.StartWith(t, testsshd.Options{User: "alice", Password: "pw", KeyboardInteractive: true})
	trust(t, home, srv)
	svc := newTestService(t)
	if res := svc.Connect(context.Background(), ConnectRequest{Host: "127.0.0.1", Port: srv.Port, User: "alice", Password: "pw"}); res.Connection == nil {
		t.Fatalf("connect failed: %+v", res)
	}
}

func TestConnectThroughJumpHost(t *testing.T) {
	home := isolateHome(t)
	_, pub, pemBytes := newKey(t, "")
	writeFile(t, filepath.Join(home, ".ssh", "id_ed25519"), string(pemBytes))
	jump := testsshd.StartWith(t, testsshd.Options{User: "hop", AuthorizedKeys: []ssh.PublicKey{pub}})
	target := testsshd.Start(t, "alice", "pw")
	trust(t, home, jump, target)
	writeConfig(t, home, "Host target\n  HostName 127.0.0.1\n  Port "+strconv.Itoa(target.Port)+
		"\n  ProxyJump hop@"+jump.Addr+",ignored@second.hop\n")
	svc := newTestService(t)

	res := svc.Connect(context.Background(), ConnectRequest{Host: "target", User: "alice", Password: "pw"})
	if res.Connection == nil {
		t.Fatalf("connect through the jump host failed: %+v", res)
	}
	c, err := svc.reg.Get(res.Connection.ID)
	if err != nil {
		t.Fatal(err)
	}
	if c.jump == nil {
		t.Fatal("jump host connection not kept")
	}
	if _, err := c.SFTP.Getwd(); err != nil {
		t.Fatalf("sftp through the jump host: %v", err)
	}
	// Disconnecting closes the jump host connection too.
	svc.Disconnect(res.Connection.ID)
	if _, _, err := c.jump.SendRequest("keepalive@openssh.com", true, nil); err == nil {
		t.Fatal("jump host connection still open after Disconnect")
	}
}

func TestConnectErrors(t *testing.T) {
	home := isolateHome(t)
	svc := newTestService(t)

	if res := svc.Connect(context.Background(), ConnectRequest{Host: "  "}); res.Error != "host is required" {
		t.Errorf("empty host: %+v", res)
	}

	closed := freePort(t)
	if res := svc.Connect(context.Background(), ConnectRequest{Host: "127.0.0.1", Port: closed, User: "a", Password: "b"}); res.Error == "" || res.Connection != nil {
		t.Errorf("closed port: %+v", res)
	}

	// A server that isn't SSH: the handshake fails with something other than auth.
	ln, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { ln.Close() })
	go func() {
		for {
			c, err := ln.Accept()
			if err != nil {
				return
			}
			_, _ = c.Write([]byte("HTTP/1.1 400 Bad Request\r\n\r\n"))
			c.Close()
		}
	}()
	notSSH := ln.Addr().(*net.TCPAddr).Port
	if res := svc.Connect(context.Background(), ConnectRequest{Host: "127.0.0.1", Port: notSSH, User: "a", Password: "b"}); res.Error == "" || res.NeedPassword {
		t.Errorf("not an SSH server: %+v", res)
	}

	noSFTP := testsshd.StartWith(t, testsshd.Options{User: "alice", Password: "pw", NoSFTP: true})
	trust(t, home, noSFTP)
	if res := svc.Connect(context.Background(), ConnectRequest{Host: "127.0.0.1", Port: noSFTP.Port, User: "alice", Password: "pw"}); !strings.Contains(res.Error, "sftp subsystem unavailable") {
		t.Errorf("no sftp: %+v", res)
	}

	// The jump host is down.
	writeConfig(t, home, "Host viadown\n  HostName 127.0.0.1\n  ProxyJump 127.0.0.1:"+strconv.Itoa(closed)+"\n")
	if res := svc.Connect(context.Background(), ConnectRequest{Host: "viadown", User: "a", Password: "b"}); !strings.Contains(res.Error, "proxy jump") {
		t.Errorf("jump host down: %+v", res)
	}
	// The jump host works but the target behind it is down.
	_, pub, pemBytes := newKey(t, "")
	writeFile(t, filepath.Join(home, ".ssh", "id_ed25519"), string(pemBytes))
	hop := testsshd.StartWith(t, testsshd.Options{User: "hop", AuthorizedKeys: []ssh.PublicKey{pub}})
	trust(t, home, hop)
	writeConfig(t, home, "Host viajump\n  HostName 127.0.0.1\n  Port "+strconv.Itoa(closed)+"\n  ProxyJump hop@"+hop.Addr+"\n")
	if res := svc.Connect(context.Background(), ConnectRequest{Host: "viajump", User: "a", Password: "b"}); res.Error == "" || res.Connection != nil {
		t.Errorf("target behind jump host down: %+v", res)
	}
}

func TestUnreadableKnownHosts(t *testing.T) {
	home := isolateHome(t)
	srv := testsshd.Start(t, "alice", "pw")
	if err := os.Mkdir(filepath.Join(home, ".ssh", "known_hosts"), 0o700); err != nil {
		t.Fatal(err)
	}
	svc := newTestService(t)
	res := svc.Connect(context.Background(), ConnectRequest{Host: "127.0.0.1", Port: srv.Port, User: "alice", Password: "pw"})
	if !strings.Contains(res.Error, "known_hosts") {
		t.Fatalf("expected a known_hosts error, got %+v", res)
	}
}

func TestDroppedConnectionIsReported(t *testing.T) {
	home := isolateHome(t)
	old := keepAliveEvery
	keepAliveEvery = 20 * time.Millisecond
	t.Cleanup(func() { keepAliveEvery = old })
	srv := testsshd.Start(t, "alice", "pw")
	trust(t, home, srv)
	svc := newTestService(t)
	dropped := make(chan string, 2)
	emit = func(_ window.Target, name string, data any) {
		if name == EventDisconnected {
			dropped <- data.(string)
		}
	}

	req := ConnectRequest{Host: "127.0.0.1", Port: srv.Port, User: "alice", Password: "pw"}
	kept := svc.Connect(context.Background(), req)
	gone := svc.Connect(context.Background(), req)
	if kept.Connection == nil || gone.Connection == nil {
		t.Fatalf("connect failed: %+v %+v", kept, gone)
	}
	time.Sleep(100 * time.Millisecond) // a few keepalives succeed

	// Closing it in the app isn't reported as a drop.
	svc.Disconnect(kept.Connection.ID)
	srv.DropConnections()
	select {
	case id := <-dropped:
		if id != gone.Connection.ID {
			t.Fatalf("reported %s, want %s", id, gone.Connection.ID)
		}
	case <-time.After(5 * time.Second):
		t.Fatal("dropped connection not reported")
	}
	if _, err := svc.reg.Get(gone.Connection.ID); err == nil {
		t.Fatal("dropped connection still registered")
	}
	select {
	case id := <-dropped:
		t.Fatalf("also reported %s, which was closed in the app", id)
	case <-time.After(100 * time.Millisecond):
	}
}

func TestRegistryGetUnknown(t *testing.T) {
	if _, err := NewRegistry().Get("nope"); err == nil {
		t.Fatal("expected an error for an unknown connection")
	}
}

func TestConfirmHostKeyWithoutPrompt(t *testing.T) {
	NewService(NewRegistry()).ConfirmHostKey("unknown", true) // must not block or panic
}

// freePort returns a local port with nothing listening on it.
func freePort(t *testing.T) int {
	t.Helper()
	ln, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	port := ln.Addr().(*net.TCPAddr).Port
	ln.Close()
	return port
}
