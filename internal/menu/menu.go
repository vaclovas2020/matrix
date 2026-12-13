// Package menu fills the File menu's workspace items: Open File or Folder…, SSH Hosts from
// ~/.ssh/config, Recent Workspaces, which the frontend keeps up to date, and Close
// Workspace. Picking one tells the window in front. It also adds the Help menu.
package menu

import (
	"net/url"
	"slices"
	"sync"

	"github.com/vaclovas2020/matrix/internal/window"
	"github.com/wailsapp/wails/v3/pkg/application"
)

// Events sent to the window in front when one of the items is picked.
const (
	// EventOpenRecent carries the key of the workspace to open.
	EventOpenRecent     = "menu:open-recent"
	EventClearRecent    = "menu:clear-recent"
	EventCloseWorkspace = "menu:close-workspace"
	EventOpenLocal      = "menu:open-local"
	// EventConnectHost carries the alias of the host to connect to.
	EventConnectHost = "menu:connect-host"
)

func init() {
	application.RegisterEvent[string](EventOpenRecent)
	application.RegisterEvent[string](EventClearRecent)
	application.RegisterEvent[string](EventCloseWorkspace)
	application.RegisterEvent[string](EventOpenLocal)
	application.RegisterEvent[string](EventConnectHost)
}

// Labels of the items.
const (
	RecentLabel         = "Recent Workspaces"
	NoRecentLabel       = "No Recent Workspaces"
	ClearRecentLabel    = "Clear Recent Workspaces"
	CloseWorkspaceLabel = "Close Workspace"
	OpenLocalLabel      = "Open File or Folder…"
	HostsLabel          = "SSH Hosts"
	NoHostsLabel        = "No Hosts in ~/.ssh/config"
)

// Workspace is an entry of Recent Workspaces.
type Workspace struct {
	// Key tells the frontend which workspace to open.
	Key string `json:"key"`
	// Label is what the menu shows.
	Label string `json:"label"`
}

// Service keeps Recent Workspaces in step with the frontend's list, and SSH Hosts in step
// with ~/.ssh/config.
type Service struct {
	// mu serializes rebuilds of the menu. The main thread never waits for it: a rebuild
	// waits for the main thread to update the menu.
	mu     sync.Mutex
	root   *application.Menu // the app menu, rebuilt after a change
	recent *application.Menu // the Recent Workspaces submenu
	hosts  *application.Menu // the SSH Hosts submenu
	// listHosts returns the host aliases in ~/.ssh/config; shown is what SSH Hosts lists.
	listHosts func() []string
	shown     []string
	// itemsMu guards items, which the Dock menu reads on the main thread.
	itemsMu sync.Mutex
	items   []Workspace
	front   func() window.Target
	emit    func(to window.Target, name string, data any) // overridable for tests
}

// NewService creates the service. listHosts returns the host aliases SSH Hosts offers.
// Attach adds its items to the menu.
func NewService(listHosts func() []string) *Service {
	return &Service{
		front:     func() window.Target { return nil },
		emit:      window.Emit,
		listHosts: listHosts,
	}
}

// Attach adds Open File or Folder…, SSH Hosts, Recent Workspaces and Close Workspace to
// file, a submenu of root. front returns the window in front, or nil when there is none:
// that window gets the events.
//
//wails:ignore
func (s *Service) Attach(root, file *application.Menu, front func() window.Target) {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.root = root
	s.front = front
	file.AddSeparator()
	file.Add(OpenLocalLabel).SetAccelerator("CmdOrCtrl+O").OnClick(func(*application.Context) { s.openLocal() })
	s.hosts = file.AddSubmenu(HostsLabel)
	file.AddSeparator()
	s.recent = file.AddSubmenu(RecentLabel)
	file.AddSeparator()
	file.Add(CloseWorkspaceLabel).OnClick(func(*application.Context) { s.closeWorkspace() })
	s.shown = s.listHosts()
	s.fillHosts()
	s.fill()
}

// RefreshHosts reads ~/.ssh/config again and updates SSH Hosts if its hosts changed.
//
//wails:ignore
func (s *Service) RefreshHosts() {
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.hosts == nil {
		return
	}
	hosts := s.listHosts()
	if slices.Equal(hosts, s.shown) {
		return
	}
	s.shown = hosts
	s.fillHosts()
	// Does nothing until the app runs.
	s.root.Update()
}

// SetRecent replaces the workspaces in Recent Workspaces, most recent first.
func (s *Service) SetRecent(items []Workspace) {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.itemsMu.Lock()
	s.items = append([]Workspace(nil), items...)
	s.itemsMu.Unlock()
	if s.recent == nil {
		return
	}
	s.fill()
	// Does nothing until the app runs.
	s.root.Update()
}

// Recent returns the workspaces in Recent Workspaces, most recent first.
//
//wails:ignore
func (s *Service) Recent() []Workspace {
	s.itemsMu.Lock()
	defer s.itemsMu.Unlock()
	return append([]Workspace(nil), s.items...)
}

// Hosts returns the hosts in ~/.ssh/config, read again.
//
//wails:ignore
func (s *Service) Hosts() []string { return s.listHosts() }

// WindowURL is the URL of a new window that opens the recent workspace with this key.
func WindowURL(key string) string {
	return "/?new&open=" + url.QueryEscape(key)
}

// HostWindowURL is the URL of a new window that connects to the SSH host with this alias.
func HostWindowURL(alias string) string {
	return "/?new&host=" + url.QueryEscape(alias)
}

// PickWindowURL is the URL of a new window that asks for a local file or folder to open.
const PickWindowURL = "/?new&pick"

// fill rebuilds the Recent Workspaces submenu from s.items. Call it with s.mu held: only
// SetRecent, which also holds it, changes s.items.
// The click handlers don't take s.mu: AppKit may run them while an update waits for it.
func (s *Service) fill() {
	s.recent.Clear()
	if len(s.items) == 0 {
		s.recent.Add(NoRecentLabel).SetEnabled(false)
		return
	}
	for _, w := range s.items {
		key := w.Key
		s.recent.Add(w.Label).OnClick(func(*application.Context) { s.openRecent(key) })
	}
	s.recent.AddSeparator()
	s.recent.Add(ClearRecentLabel).OnClick(func(*application.Context) { s.clearRecent() })
}

// fillHosts rebuilds the SSH Hosts submenu from s.shown. Call it with s.mu held.
func (s *Service) fillHosts() {
	s.hosts.Clear()
	if len(s.shown) == 0 {
		s.hosts.Add(NoHostsLabel).SetEnabled(false)
		return
	}
	for _, alias := range s.shown {
		s.hosts.Add(alias).OnClick(func(*application.Context) { s.connectHost(alias) })
	}
}

func (s *Service) openLocal() { s.send(EventOpenLocal, "") }

func (s *Service) connectHost(alias string) { s.send(EventConnectHost, alias) }

func (s *Service) openRecent(key string) { s.send(EventOpenRecent, key) }

func (s *Service) clearRecent() { s.send(EventClearRecent, "") }

func (s *Service) closeWorkspace() { s.send(EventCloseWorkspace, "") }

// send tells the window in front. With none, nobody is told: every window would act.
func (s *Service) send(name, data string) {
	if w := s.front(); w != nil {
		s.emit(w, name, data)
	}
}
