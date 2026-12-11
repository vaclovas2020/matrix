package sshconn

import (
	"os"
	"os/user"
	"path/filepath"
	"reflect"
	"testing"
)

func writeFile(t *testing.T, path, body string) {
	t.Helper()
	if err := os.MkdirAll(filepath.Dir(path), 0o700); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(path, []byte(body), 0o600); err != nil {
		t.Fatal(err)
	}
}

func writeConfig(t *testing.T, home, body string) {
	t.Helper()
	writeFile(t, filepath.Join(home, ".ssh", "config"), body)
}

func TestListHosts(t *testing.T) {
	home := isolateHome(t)
	writeConfig(t, home, `
Host web db
  HostName %h.example.test
  User deploy

Host db
  Port 2222

Host *.internal !secret
  User nobody

Host web
  User ignored
`)
	writeFile(t, systemConfigPath, "Host web\n  Port 2200\n")

	got := NewService(NewRegistry()).ListHosts()
	want := []Host{
		{Alias: "db", HostName: "db.example.test", User: "deploy", Port: 2222},
		{Alias: "web", HostName: "web.example.test", User: "deploy", Port: 2200},
	}
	if !reflect.DeepEqual(got, want) {
		t.Fatalf("hosts = %+v, want %+v", got, want)
	}
}

func TestListHostsWithoutConfig(t *testing.T) {
	home := isolateHome(t)
	if got := listHosts(); got == nil || len(got) != 0 {
		t.Fatalf("hosts = %#v, want an empty list", got)
	}
	// Only wildcards: still an empty list rather than nil, for the frontend.
	writeConfig(t, home, "Host *\n  User x\n")
	if got := listHosts(); got == nil || len(got) != 0 {
		t.Fatalf("hosts = %#v, want an empty list", got)
	}
}

func TestListHostsIgnoresUnreadableConfig(t *testing.T) {
	home := isolateHome(t)
	writeConfig(t, home, "Host a\n  Port 1\n  Match\n\"\n")
	if got := listHosts(); len(got) != 0 {
		t.Fatalf("hosts = %+v from an unparsable config", got)
	}
}

func TestResolveDefaults(t *testing.T) {
	isolateHome(t)
	r := resolve("example.test", "", 0)
	me, err := user.Current()
	if err != nil {
		t.Fatal(err)
	}
	if r.hostName != "example.test" || r.port != 22 || r.user != me.Username || r.proxyJump != "" || len(r.identityFiles) != 0 {
		t.Fatalf("resolved %+v, want plain defaults", r)
	}
}

func TestResolveOverridesAndConfig(t *testing.T) {
	home := isolateHome(t)
	writeConfig(t, home, `
Host box
  HostName 10.0.0.5
  User cfguser
  Port notaport
  ProxyJump none
  IdentityFile %d/keys/%h-%r
  IdentityFile ~/keys/second
  IdentityFile ~/keys/missing
  IdentityFile ~/.ssh/id_ed25519

Host far
  ProxyJump hop@gateway:2022
`)
	first := filepath.Join(home, "keys", "10.0.0.5-cfguser")
	second := filepath.Join(home, "keys", "second")
	ed := filepath.Join(home, ".ssh", "id_ed25519")
	rsa := filepath.Join(home, ".ssh", "id_rsa")
	for _, f := range []string{first, second, ed, rsa} {
		writeFile(t, f, "key")
	}
	if err := os.Mkdir(filepath.Join(home, ".ssh", "id_ecdsa"), 0o700); err != nil {
		t.Fatal(err) // a folder, not a key: skipped
	}

	r := resolve("box", "", 0)
	if r.hostName != "10.0.0.5" || r.user != "cfguser" || r.port != 22 || r.proxyJump != "" {
		t.Fatalf("resolved %+v", r)
	}
	// Config entries first, each file once, missing ones left out.
	if want := []string{first, second, ed, rsa}; !reflect.DeepEqual(r.identityFiles, want) {
		t.Fatalf("identity files %v, want %v", r.identityFiles, want)
	}

	r = resolve("box", "override", 2022)
	if r.user != "override" || r.port != 2022 {
		t.Fatalf("explicit user and port not used: %+v", r)
	}
	if r = resolve("far", "", 0); r.proxyJump != "hop@gateway:2022" {
		t.Fatalf("proxy jump %q", r.proxyJump)
	}
}

func TestResolveReadsConfigChangesWithoutRestart(t *testing.T) {
	home := isolateHome(t)
	writeConfig(t, home, "Host box\n  HostName one.test\n")
	if r := resolve("box", "", 0); r.hostName != "one.test" {
		t.Fatalf("host name %q", r.hostName)
	}
	writeConfig(t, home, "Host box\n  HostName two.test\n")
	if r := resolve("box", "", 0); r.hostName != "two.test" {
		t.Fatalf("host name %q after editing the config", r.hostName)
	}
}

func TestExpandHome(t *testing.T) {
	home := isolateHome(t)
	for in, want := range map[string]string{
		"~":          home,
		"~/.ssh/key": filepath.Join(home, ".ssh", "key"),
		"/abs/key":   "/abs/key",
		"~other/key": "~other/key",
	} {
		if got := expandHome(in); got != want {
			t.Errorf("expandHome(%q) = %q, want %q", in, got, want)
		}
	}
}
