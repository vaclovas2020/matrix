package plugins

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"os"
	"path/filepath"
	"slices"
	"sort"
	"strings"
	"sync"
	"time"

	"github.com/vaclovas2020/matrix/internal/window"
	"github.com/wailsapp/wails/v3/pkg/application"
)

// EventChanged is sent to every window when a plugin is installed, uninstalled, enabled or
// disabled, so each one loads or unloads it, and when plugin settings change.
const EventChanged = "plugins:changed"

// EventUpdated is sent to every window when plugins were updated in the background, with
// each one's name and new version, such as "Go 1.3.0".
const EventUpdated = "plugins:updated"

func init() {
	application.RegisterEvent[string](EventChanged)
	application.RegisterEvent[[]string](EventUpdated)
}

// Plugin is a plugin as the Plugins page lists it.
type Plugin struct {
	Manifest
	Builtin bool `json:"builtin"`
	Enabled bool `json:"enabled"`
	// Error says what is wrong with an installed plugin that can't be loaded, such as a
	// broken manifest. Such a plugin can still be uninstalled.
	Error string `json:"error"`
}

// Candidate is a plugin about to be installed from a file, and the version of it that is
// installed already, if any.
type Candidate struct {
	Manifest
	Installed string `json:"installed"`
}

// settings is what plugins.json keeps.
type settings struct {
	Disabled []string `json:"disabled"`
	// AutoUpdate is whether newer versions from the marketplace are installed in the
	// background; missing means yes.
	AutoUpdate *bool `json:"autoUpdate,omitempty"`
}

// Service lists, installs, uninstalls, enables and disables plugins.
type Service struct {
	version  string
	builtins []Manifest
	// dir holds the installed plugins, one folder each, named by id. settingsPath is where
	// which plugins are disabled is kept. Both are "" when there is no config folder.
	dir, settingsPath string
	// marketplace is the marketplace's base URL, and client what fetches from it.
	marketplace string
	client      *http.Client
	// changed tells the windows a plugin changed; updated tells them which plugins were
	// updated in the background; pick asks for a plugin to install.
	changed func()
	updated func(names []string)
	pick    func(ctx context.Context) (string, error)
	// firstCheck and checkEvery are when the marketplace is checked for updates: first
	// after start, then again and again. stop ends those checks.
	firstCheck, checkEvery time.Duration
	stop                   context.CancelFunc

	// installMu keeps installs from the marketplace one at a time.
	installMu sync.Mutex

	mu         sync.Mutex
	disabled   map[string]bool
	autoUpdate bool
}

// NewService keeps plugins in the user's config folder, next to the window state. version is
// the running release's (or "dev"); builtins are the plugins built into the app.
func NewService(version string, builtins []Manifest) *Service {
	base := ""
	if dir, err := os.UserConfigDir(); err == nil {
		base = filepath.Join(dir, "Matrix")
	}
	return newService(version, builtins, base)
}

func newService(version string, builtins []Manifest, base string) *Service {
	s := &Service{
		version:     version,
		builtins:    builtins,
		marketplace: DefaultMarketplace,
		client:      &http.Client{Timeout: 60 * time.Second},
		changed:     func() { window.Emit(nil, EventChanged, "") },
		updated:     func(names []string) { window.Emit(nil, EventUpdated, names) },
		pick:        pickFile,
		firstCheck:  20 * time.Second,
		checkEvery:  6 * time.Hour,
		disabled:    map[string]bool{},
		autoUpdate:  true,
	}
	if base != "" {
		s.dir = filepath.Join(base, "plugins")
		s.settingsPath = filepath.Join(base, "plugins.json")
		s.loadSettings()
		s.removeLeftovers()
	}
	return s
}

func (s *Service) loadSettings() {
	b, err := os.ReadFile(s.settingsPath)
	if err != nil {
		return
	}
	var st settings
	if json.Unmarshal(b, &st) != nil {
		return
	}
	for _, id := range st.Disabled {
		s.disabled[id] = true
	}
	if st.AutoUpdate != nil {
		s.autoUpdate = *st.AutoUpdate
	}
}

// saveSettings writes plugins.json; s.mu is held.
func (s *Service) saveSettings() error {
	if s.settingsPath == "" {
		return errors.New("there is no folder to keep the setting in")
	}
	st := settings{Disabled: []string{}}
	if !s.autoUpdate {
		st.AutoUpdate = new(bool)
	}
	for id, off := range s.disabled {
		if off {
			st.Disabled = append(st.Disabled, id)
		}
	}
	sort.Strings(st.Disabled)
	b, _ := json.MarshalIndent(st, "", "  ")
	if err := os.MkdirAll(filepath.Dir(s.settingsPath), 0o755); err != nil {
		return err
	}
	tmp := s.settingsPath + ".tmp"
	if err := os.WriteFile(tmp, b, 0o644); err != nil {
		return err
	}
	return os.Rename(tmp, s.settingsPath)
}

// removeLeftovers deletes what an install or update that didn't finish left behind.
func (s *Service) removeLeftovers() {
	entries, _ := os.ReadDir(s.dir)
	for _, e := range entries {
		if strings.HasPrefix(e.Name(), ".install-") || strings.HasPrefix(e.Name(), ".replace-") || strings.HasPrefix(e.Name(), ".download-") {
			_ = os.RemoveAll(filepath.Join(s.dir, e.Name()))
		}
	}
}

func (s *Service) isBuiltin(id string) bool {
	return slices.ContainsFunc(s.builtins, func(m Manifest) bool { return m.ID == id })
}

// List returns the built-in plugins, then the installed ones by name.
func (s *Service) List() []Plugin {
	s.mu.Lock()
	defer s.mu.Unlock()
	out := make([]Plugin, 0, len(s.builtins))
	for _, m := range s.builtins {
		out = append(out, Plugin{Manifest: m, Builtin: true, Enabled: !s.disabled[m.ID]})
	}
	return append(out, s.installed()...)
}

// installed lists the plugins in s.dir by name; s.mu is held.
func (s *Service) installed() []Plugin {
	entries, _ := os.ReadDir(s.dir)
	var out []Plugin
	for _, e := range entries {
		id := e.Name()
		if !e.IsDir() || !validID(id) || s.isBuiltin(id) {
			continue
		}
		p := Plugin{Enabled: !s.disabled[id]}
		m, err := readManifest(filepath.Join(s.dir, id))
		p.Manifest = m
		switch {
		case err != nil:
			p.Error = err.Error()
		case m.ID != id:
			p.Error = fmt.Sprintf("its manifest says its id is %q", m.ID)
		}
		// A broken plugin is listed under its folder's name, so it can be uninstalled.
		p.ID = id
		if p.Name == "" {
			p.Name = id
		}
		out = append(out, p)
	}
	sort.Slice(out, func(i, j int) bool { return strings.ToLower(out[i].Name) < strings.ToLower(out[j].Name) })
	return out
}

// installedVersion is the version of the plugin installed as id, or "" if there is none;
// s.mu is held.
func (s *Service) installedVersion(id string) string {
	for _, p := range s.installed() {
		if p.ID == id {
			if p.Version == "" {
				return "?"
			}
			return p.Version
		}
	}
	return ""
}

// SetEnabled turns a plugin on or off, in every window.
func (s *Service) SetEnabled(id string, enabled bool) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	if !s.isBuiltin(id) && s.installedVersion(id) == "" {
		return fmt.Errorf("there is no plugin %q", id)
	}
	before := s.disabled[id]
	s.disabled[id] = !enabled
	if err := s.saveSettings(); err != nil {
		s.disabled[id] = before
		return err
	}
	s.changed()
	return nil
}

// AutoUpdate reports whether newer versions of installed plugins are installed from the
// marketplace in the background.
func (s *Service) AutoUpdate() bool {
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.autoUpdate
}

// SetAutoUpdate turns background updates of installed plugins on or off.
func (s *Service) SetAutoUpdate(on bool) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	before := s.autoUpdate
	s.autoUpdate = on
	if err := s.saveSettings(); err != nil {
		s.autoUpdate = before
		return err
	}
	s.changed()
	return nil
}

// Uninstall removes an installed plugin. Built-in plugins can only be disabled.
func (s *Service) Uninstall(id string) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.isBuiltin(id) {
		return errors.New("plugins built into Matrix can't be uninstalled; disable them instead")
	}
	if !validID(id) || s.installedVersion(id) == "" {
		return fmt.Errorf("there is no plugin %q", id)
	}
	if err := os.RemoveAll(filepath.Join(s.dir, id)); err != nil {
		return err
	}
	if s.disabled[id] {
		delete(s.disabled, id)
		_ = s.saveSettings()
	}
	s.changed()
	return nil
}

// PickFile asks for a plugin's folder or .zip, in a sheet of the window that asks. It
// returns "" if the user cancelled.
func (s *Service) PickFile(ctx context.Context) (string, error) {
	return s.pick(ctx)
}

func pickFile(ctx context.Context) (string, error) {
	app := application.Get()
	win := app.Window.Current()
	if w, ok := ctx.Value(application.WindowKey).(application.Window); ok {
		win = w
	}
	return app.Dialog.OpenFile().
		CanChooseFiles(true).
		CanChooseDirectories(true).
		AddFilter("Plugin (.zip)", "*.zip").
		SetMessage("Choose a plugin: a .zip file or a folder with a plugin.json").
		SetButtonText("Install").
		AttachToWindow(win).
		PromptForSingleSelection()
}

// Inspect reads the plugin at path, a folder or a .zip, without installing it, so the user
// can be asked first.
func (s *Service) Inspect(path string) (Candidate, error) {
	st, err := s.stage(path)
	if err != nil {
		return Candidate{}, err
	}
	defer st.discard()
	s.mu.Lock()
	defer s.mu.Unlock()
	return Candidate{Manifest: st.manifest, Installed: s.installedVersion(st.manifest.ID)}, nil
}

// InstallFile installs the plugin at path, a folder or a .zip, replacing any version of it
// installed before.
func (s *Service) InstallFile(path string) (Plugin, error) {
	st, err := s.stage(path)
	if err != nil {
		return Plugin{}, err
	}
	return s.install(st)
}

// install moves a staged plugin into place and tells the windows.
func (s *Service) install(st *staged) (Plugin, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	if err := s.commit(st); err != nil {
		return Plugin{}, err
	}
	s.changed()
	return Plugin{Manifest: st.manifest, Enabled: !s.disabled[st.manifest.ID]}, nil
}

// enabledDir is the folder of an installed plugin that is enabled, for Middleware.
func (s *Service) enabledDir(id string) (string, bool) {
	if s.dir == "" || !validID(id) || s.isBuiltin(id) {
		return "", false
	}
	s.mu.Lock()
	off := s.disabled[id]
	s.mu.Unlock()
	if off {
		return "", false
	}
	dir := filepath.Join(s.dir, id)
	if st, err := os.Stat(dir); err != nil || !st.IsDir() {
		return "", false
	}
	return dir, true
}
