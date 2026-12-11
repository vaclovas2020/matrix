package update

import (
	"archive/zip"
	"bytes"
	"context"
	"crypto/sha256"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/wailsapp/wails/v3/pkg/updater"
)

type fakeHost struct{ events []string }

func (h *fakeHost) Emit(name string, _ ...any) bool { h.events = append(h.events, name); return false }
func (h *fakeHost) OnEvent(string, func(any)) func() { return func() {} }
func (h *fakeHost) OpenWindow(updater.WindowOptions) updater.WindowHandle { return nil }
func (h *fakeHost) Quit()                                                 {}

// zippedApp builds a zip shaped like `ditto -c -k --keepParent matrix.app`.
func zippedApp(t *testing.T) []byte {
	var buf bytes.Buffer
	zw := zip.NewWriter(&buf)
	for name, body := range map[string]string{
		"matrix.app/Contents/Info.plist":   "<plist/>",
		"matrix.app/Contents/MacOS/matrix": "#!/bin/sh\necho new\n",
	} {
		hdr := &zip.FileHeader{Name: name, Method: zip.Deflate}
		hdr.SetMode(0o755)
		w, err := zw.CreateHeader(hdr)
		if err != nil {
			t.Fatal(err)
		}
		_, _ = w.Write([]byte(body))
	}
	if err := zw.Close(); err != nil {
		t.Fatal(err)
	}
	return buf.Bytes()
}

// runUpdater drives the real Wails updater (download → verify → unzip) against a
// fake GitHub release signed with signer, while the app trusts trustedPub.
func runUpdater(t *testing.T, signWith string, trustPub []byte) (*updater.Updater, error) {
	payload := zippedApp(t)
	sum := sha256.Sum256(payload)
	priv, err := ParsePrivateKey(signWith)
	if err != nil {
		t.Fatal(err)
	}
	srv := fakeGitHub(t, "v9.9.9", payload, SignDigest(priv, sum[:]), true)
	p, err := newSignedProvider("o/r", srv.URL, srv.Client())
	if err != nil {
		t.Fatal(err)
	}
	u := updater.New(&fakeHost{})
	if err := u.Init(updater.Config{
		CurrentVersion: "1.0.0",
		Providers:      []updater.Provider{p},
		PublicKey:      trustPub,
		Window:         updater.WindowNone,
		Platform:       "darwin",
		Arch:           "arm64",
	}); err != nil {
		t.Fatal(err)
	}
	return u, u.CheckAndInstall(context.Background())
}

func TestUpdaterInstallsSignedRelease(t *testing.T) {
	seed, pubB64, _ := GenerateKey()
	pub, _ := ParsePublicKey(pubB64)
	u, err := runUpdater(t, seed, pub)
	if err != nil {
		t.Fatalf("install failed: %v", err)
	}
	if u.State() != updater.StateReady {
		t.Fatalf("state = %s, want ready", u.State())
	}
	staged := u.DownloadedPath()
	if filepath.Base(staged) != "matrix.app" {
		t.Fatalf("staged %q, want matrix.app", staged)
	}
	if b, err := os.ReadFile(filepath.Join(staged, "Contents/MacOS/matrix")); err != nil || !strings.Contains(string(b), "echo new") {
		t.Fatalf("staged bundle content: %q %v", b, err)
	}
}

func TestUpdaterRejectsReleaseSignedWithOtherKey(t *testing.T) {
	attackerSeed, _, _ := GenerateKey()
	_, trustedB64, _ := GenerateKey()
	trusted, _ := ParsePublicKey(trustedB64)
	u, err := runUpdater(t, attackerSeed, trusted)
	if err == nil || !strings.Contains(err.Error(), "signature") {
		t.Fatalf("expected signature failure, got %v", err)
	}
	if u.State() == updater.StateReady {
		t.Fatal("untrusted update was staged")
	}
}
