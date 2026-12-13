package update

import (
	"context"
	"errors"
	"fmt"
	"log"
	"os"
	"regexp"
	"sync"
	"time"

	"github.com/wailsapp/wails/v3/pkg/application"
	"github.com/wailsapp/wails/v3/pkg/updater"
)

const (
	// Repository whose GitHub Releases are the update feed.
	Repository = "vaclovas2020/matrix"
	// PublicKey verifies release signatures. Its private half is the
	// UPDATE_SIGNING_KEY secret used by .github/workflows/release.yml.
	PublicKey = "fUtKboO7j0bMVzJcCvk8ALuUHNqGbuIY3kloYQfmNdk="

	firstCheckDelay = 15 * time.Second
	checkEvery      = 6 * time.Hour
)

var semverRe = regexp.MustCompile(`^\d+\.\d+\.\d+`)

// Labels of the menu item that checks for updates, or restarts into one that is ready.
const (
	CheckLabel   = "Check for Updates…"
	RestartLabel = "Restart to Update…"
)

// Status describes the running build and any update waiting for a restart.
type Status struct {
	Version string `json:"version"`
	// Enabled is false for development builds (no release version stamped in).
	Enabled bool `json:"enabled"`
	// ReadyVersion is set once a newer version is downloaded, verified and
	// staged; it is applied by Restart.
	ReadyVersion string `json:"readyVersion"`
}

// Service updates the app silently: it checks GitHub Releases at startup and
// every few hours, downloads and verifies any newer signed release in the
// background, and stages it. Switching to the new version needs a restart,
// which only happens when the user asks for it (Restart).
type Service struct {
	version string
	// checking is held while a check or download runs, so that "Check for
	// Updates…" waits for one that is already running in the background.
	checking sync.Mutex
	mu       sync.Mutex
	upd      *updater.Updater
	ready    string
	stop     context.CancelFunc
	lock     *os.File // held while running, see cleanStaging

	// refused is the version whose download failed the code signature check,
	// and refusedWhy why; it isn't downloaded again until the app restarts.
	refused, refusedWhy string
	// onReady is called once an update is staged.
	onReady func()
}

// NewService creates the update service for the running version ("dev" disables updates).
func NewService(version string) *Service { return &Service{version: version} }

// Attach configures the app's updater. Call once after application.New.
func (s *Service) Attach(app *application.App) error {
	if !semverRe.MatchString(s.version) {
		return nil // development build
	}
	s.cleanOldDownloads()
	pub, err := ParsePublicKey(PublicKey)
	if err != nil {
		return err
	}
	provider, err := newSignedProvider(Repository, "", nil)
	if err != nil {
		return err
	}
	if err := app.Updater.Init(updater.Config{
		CurrentVersion: s.version,
		Providers:      []updater.Provider{provider},
		PublicKey:      pub,
		Window:         updater.WindowNone, // silent: no update window
	}); err != nil {
		return err
	}
	app.Event.On(updater.EventError, func(e *application.CustomEvent) {
		log.Printf("updater: %v", e.Data)
	})
	s.mu.Lock()
	s.upd = app.Updater
	s.mu.Unlock()
	return nil
}

// ServiceStartup starts the background check → download → install loop.
func (s *Service) ServiceStartup(ctx context.Context, _ application.ServiceOptions) error {
	ctx, s.stop = context.WithCancel(ctx)
	go func() {
		wait := firstCheckDelay
		for {
			select {
			case <-ctx.Done():
				return
			case <-time.After(wait):
			}
			wait = checkEvery
			if err := s.checkAndInstall(ctx); err != nil {
				log.Printf("update: %v", err)
			}
		}
	}()
	return nil
}

// ServiceShutdown stops background checks.
func (s *Service) ServiceShutdown() error {
	if s.stop != nil {
		s.stop()
	}
	return nil
}

func (s *Service) updater() *updater.Updater {
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.upd
}

// checkAndInstall checks for a newer release, then downloads, verifies and
// stages it. Besides the release signature the updater checks, the app inside
// must be signed by Matrix's developer; one that isn't is deleted, not staged.
// The staged version is recorded before it returns: the updater
// also announces it with an event, but Wails delivers events to listeners
// later, after Status may already have been asked.
func (s *Service) checkAndInstall(ctx context.Context) error {
	u := s.updater()
	if u == nil {
		return nil
	}
	s.checking.Lock()
	defer s.checking.Unlock()
	if s.Status().ReadyVersion != "" {
		return nil // staged already, waiting for a restart
	}
	ctx, cancel := context.WithTimeout(ctx, 30*time.Minute)
	defer cancel()
	rel, err := u.Check(ctx)
	if err != nil || rel == nil {
		return err
	}
	s.mu.Lock()
	refused, why := s.refused, s.refusedWhy
	s.mu.Unlock()
	if rel.Version == refused {
		return fmt.Errorf("update %s was refused: %s", refused, why)
	}
	if err := u.DownloadAndInstall(ctx); err != nil {
		return err
	}
	if err := checkDownload(ctx, u.DownloadedPath()); err != nil {
		s.mu.Lock()
		s.refused, s.refusedWhy = rel.Version, err.Error()
		s.mu.Unlock()
		return fmt.Errorf("update %s was refused: %w", rel.Version, err)
	}
	s.mu.Lock()
	s.ready = rel.Version
	onReady := s.onReady
	s.mu.Unlock()
	if onReady != nil {
		onReady()
	}
	return nil
}

// OnReady sets what to call once an update is staged, such as relabelling the menu item.
//
//wails:ignore
func (s *Service) OnReady(f func()) {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.onReady = f
}

// MenuLabel is the label of the menu item for updates: it restarts into a staged update,
// or else checks for one.
//
//wails:ignore
func (s *Service) MenuLabel() string {
	if s.Status().ReadyVersion != "" {
		return RestartLabel
	}
	return CheckLabel
}

// Status returns the running version and any staged update.
func (s *Service) Status() Status {
	s.mu.Lock()
	defer s.mu.Unlock()
	return Status{Version: s.version, Enabled: s.upd != nil, ReadyVersion: s.ready}
}

// CheckNow runs a check (and silent install) immediately, e.g. from the
// "Check for Updates…" menu item. If a background check is running, it waits
// for that one instead. It returns the resulting status.
func (s *Service) CheckNow() (Status, error) {
	if s.updater() == nil {
		return s.Status(), errors.New("updates are disabled in development builds")
	}
	err := s.checkAndInstall(context.Background())
	return s.Status(), err
}

// Restart quits and relaunches into the staged update.
func (s *Service) Restart() error {
	u := s.updater()
	if u == nil || s.Status().ReadyVersion == "" {
		return errors.New("no update is ready to install")
	}
	return u.Restart(context.Background())
}

// checkDownload checks the code signature of the app the updater staged, and deletes
// the app if it fails.
func checkDownload(ctx context.Context, staged string) error {
	if staged == "" {
		return errNoDownload
	}
	err := checkCodeSignature(ctx, staged)
	if err != nil {
		if rmErr := removeDownload(staged); rmErr != nil {
			log.Printf("update: remove refused download: %v", rmErr)
		}
	}
	return err
}
