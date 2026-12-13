package update

import (
	"archive/zip"
	"bytes"
	"context"
	"crypto/sha256"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/wailsapp/wails/v3/pkg/updater"
)

type fakeHost struct{ events []string }

func (h *fakeHost) Emit(name string, _ ...any) bool                       { h.events = append(h.events, name); return false }
func (h *fakeHost) OnEvent(string, func(any)) func()                      { return func() {} }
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

// newUpdater sets up the real Wails updater against a fake GitHub release of 9.9.9
// signed with signWith, while the app trusts trustPub. wrap, if set, wraps the provider.
func newUpdater(t *testing.T, signWith string, trustPub []byte, wrap func(updater.Provider) updater.Provider) *updater.Updater {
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
	var provider updater.Provider = p
	if wrap != nil {
		provider = wrap(p)
	}
	u := updater.New(&fakeHost{})
	if err := u.Init(updater.Config{
		CurrentVersion: "1.0.0",
		Providers:      []updater.Provider{provider},
		PublicKey:      trustPub,
		Window:         updater.WindowNone,
		Platform:       "darwin",
		Arch:           "arm64",
	}); err != nil {
		t.Fatal(err)
	}
	return u
}

// runUpdater drives the updater through download → verify → unzip.
func runUpdater(t *testing.T, signWith string, trustPub []byte) (*updater.Updater, error) {
	u := newUpdater(t, signWith, trustPub, nil)
	return u, u.CheckAndInstall(context.Background())
}

// gatedProvider holds every check until open is closed.
type gatedProvider struct {
	updater.Provider
	open chan struct{}
}

func (g gatedProvider) Check(ctx context.Context, req updater.CheckRequest) (*updater.Release, error) {
	<-g.open
	return g.Provider.Check(ctx, req)
}

func TestCheckNowReportsTheStagedUpdate(t *testing.T) {
	fakeCodesign(t, 0, "")
	seed, pubB64, _ := GenerateKey()
	pub, _ := ParsePublicKey(pubB64)
	s := &Service{version: "1.0.0", upd: newUpdater(t, seed, pub, nil)}
	var labels []string
	s.OnReady(func() { labels = append(labels, s.MenuLabel()) })
	if got := s.MenuLabel(); got != CheckLabel {
		t.Fatalf("menu label before = %q, want %q", got, CheckLabel)
	}
	st, err := s.CheckNow()
	if err != nil || st.ReadyVersion != "9.9.9" {
		t.Fatalf("got %+v %v, want 9.9.9 ready at once", st, err)
	}
	// Told once it's staged, when the menu restarts into it.
	if want := []string{RestartLabel}; !slices.Equal(labels, want) {
		t.Fatalf("menu labels when ready = %q, want %q", labels, want)
	}
	// Asking again doesn't download it again, nor tell again.
	if st, err := s.CheckNow(); err != nil || st.ReadyVersion != "9.9.9" {
		t.Fatalf("second check: %+v %v", st, err)
	}
	if len(labels) != 1 {
		t.Fatalf("told %d times, want once", len(labels))
	}
}

func TestCheckNowWaitsForBackgroundCheck(t *testing.T) {
	fakeCodesign(t, 0, "")
	seed, pubB64, _ := GenerateKey()
	pub, _ := ParsePublicKey(pubB64)
	open := make(chan struct{})
	u := newUpdater(t, seed, pub, func(p updater.Provider) updater.Provider { return gatedProvider{p, open} })
	s := &Service{version: "1.0.0", upd: u}

	background := make(chan error, 1)
	go func() { background <- s.checkAndInstall(context.Background()) }()
	for u.State() != updater.StateChecking {
		time.Sleep(time.Millisecond)
	}
	manual := make(chan Status, 1)
	go func() {
		st, _ := s.CheckNow()
		manual <- st
	}()
	select {
	case st := <-manual:
		t.Fatalf("answered %+v while the background check was still running", st)
	case <-time.After(100 * time.Millisecond):
	}
	close(open)
	if err := <-background; err != nil {
		t.Fatal(err)
	}
	if st := <-manual; st.ReadyVersion != "9.9.9" {
		t.Fatalf("got %+v, want 9.9.9 ready", st)
	}
}

func TestCheckNowRefusesAppNotSignedByMatrixDeveloper(t *testing.T) {
	args := fakeCodesign(t, 3, "test-requirement: code failed to satisfy specified code requirement(s)")
	seed, pubB64, _ := GenerateKey()
	pub, _ := ParsePublicKey(pubB64)
	u := newUpdater(t, seed, pub, nil)
	s := &Service{version: "1.0.0", upd: u}
	st, err := s.CheckNow()
	if err == nil || !strings.Contains(err.Error(), "update 9.9.9 was refused: app signature check failed: test-requirement") || st.ReadyVersion != "" {
		t.Fatalf("got %+v %v, want 9.9.9 refused", st, err)
	}
	if _, statErr := os.Stat(u.DownloadedPath()); !os.IsNotExist(statErr) {
		t.Fatalf("refused download left on disk: %v", statErr)
	}
	if err := s.Restart(); err == nil {
		t.Fatal("Restart installed a refused update")
	}
	// It isn't downloaded and checked again.
	before, _ := os.ReadFile(args)
	if _, err := s.CheckNow(); err == nil || !strings.Contains(err.Error(), "was refused") {
		t.Fatalf("second check: %v", err)
	}
	if after, _ := os.ReadFile(args); len(after) != len(before) {
		t.Fatal("checked the refused update again")
	}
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
