package update

import (
	"context"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"sync"
	"testing"

	"github.com/wailsapp/wails/v3/pkg/application"
	"github.com/wailsapp/wails/v3/pkg/updater"
)

func TestDevelopmentBuildHasUpdatesDisabled(t *testing.T) {
	for _, version := range []string{"dev", "", "v1"} {
		s := NewService(version)
		// A development build leaves the app alone, so no app is needed.
		if err := s.Attach(nil); err != nil {
			t.Fatalf("%q: Attach: %v", version, err)
		}
		if st := s.Status(); st.Version != version || st.Enabled || st.ReadyVersion != "" {
			t.Errorf("%q: status %+v, want disabled", version, st)
		}
		if _, err := s.CheckNow(); err == nil {
			t.Errorf("%q: CheckNow succeeded in a development build", version)
		}
		if err := s.Restart(); err == nil {
			t.Errorf("%q: Restart succeeded with no update ready", version)
		}
		if err := s.checkAndInstall(context.Background()); err != nil {
			t.Errorf("%q: background check: %v", version, err)
		}
	}
}

func TestRestartNeedsAStagedUpdate(t *testing.T) {
	s := &Service{version: "1.0.0", upd: updater.New(&fakeHost{})}
	if err := s.Restart(); err == nil {
		t.Fatal("Restart succeeded with no update ready")
	}
}

func TestCheckNowReportsCheckErrors(t *testing.T) {
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		http.Error(w, "boom", http.StatusInternalServerError)
	}))
	t.Cleanup(srv.Close)
	p, err := newSignedProvider("o/r", srv.URL, srv.Client())
	if err != nil {
		t.Fatal(err)
	}
	_, pubB64, _ := GenerateKey()
	pub, _ := ParsePublicKey(pubB64)
	u := updater.New(&fakeHost{})
	if err := u.Init(updater.Config{
		CurrentVersion: "1.0.0",
		Providers:      []updater.Provider{p},
		PublicKey:      pub,
		Window:         updater.WindowNone,
		Platform:       "darwin",
		Arch:           "arm64",
	}); err != nil {
		t.Fatal(err)
	}
	s := &Service{version: "1.0.0", upd: u}
	st, err := s.CheckNow()
	if err == nil {
		t.Fatal("expected the check error")
	}
	if !st.Enabled || st.ReadyVersion != "" {
		t.Fatalf("status %+v, want enabled with nothing ready", st)
	}
}

var testApp = sync.OnceValue(func() *application.App {
	return application.New(application.Options{Name: "matrix-test"})
})

func TestAttachEnablesUpdatesForReleaseBuilds(t *testing.T) {
	app := testApp()
	// Wails has one app per process, and its updater can be set up only once.
	app.Updater = updater.New(&fakeHost{})
	s := NewService("1.2.3")
	if err := s.Attach(app); err != nil {
		t.Fatal(err)
	}
	if st := s.Status(); !st.Enabled || st.Version != "1.2.3" {
		t.Fatalf("status %+v, want updates enabled", st)
	}
}

func TestServiceStartupAndShutdown(t *testing.T) {
	s := NewService("dev")
	// Shutting down before startup is harmless.
	if err := s.ServiceShutdown(); err != nil {
		t.Fatal(err)
	}
	if err := s.ServiceStartup(context.Background(), application.ServiceOptions{}); err != nil {
		t.Fatal(err)
	}
	if s.stop == nil {
		t.Fatal("startup did not keep a way to stop the checks")
	}
	if err := s.ServiceShutdown(); err != nil {
		t.Fatal(err)
	}
}

func TestCleanOldDownloadsOutsideABundle(t *testing.T) {
	// The test binary doesn't run from a .app bundle, so there is nothing to clean.
	s := NewService("1.0.0")
	s.cleanOldDownloads()
	if s.lock != nil {
		s.lock.Close()
		t.Fatal("took the instance lock outside an app bundle")
	}
}

func TestCleanStagingReportsLockErrors(t *testing.T) {
	file := filepath.Join(t.TempDir(), "file")
	if err := os.WriteFile(file, nil, 0o600); err != nil {
		t.Fatal(err)
	}
	// The lock's folder can't be made inside a file.
	if _, err := cleanStaging(t.TempDir(), filepath.Join(file, "cache", "instance.lock")); err == nil {
		t.Fatal("expected an error when the lock folder can't be created")
	}
	// The lock path is a folder, so it can't be opened as a file.
	dir := t.TempDir()
	if _, err := cleanStaging(t.TempDir(), dir); err == nil {
		t.Fatal("expected an error when the lock can't be opened")
	}
}
