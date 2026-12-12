// Package menu fills the File menu's workspace items: Recent Workspaces, which the
// frontend keeps up to date, and Close Workspace. Picking one tells the window in front.
package menu

import (
	"net/url"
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
)

func init() {
	application.RegisterEvent[string](EventOpenRecent)
	application.RegisterEvent[string](EventClearRecent)
	application.RegisterEvent[string](EventCloseWorkspace)
}

// Labels of the items.
const (
	RecentLabel         = "Recent Workspaces"
	NoRecentLabel       = "No Recent Workspaces"
	ClearRecentLabel    = "Clear Recent Workspaces"
	CloseWorkspaceLabel = "Close Workspace"
)

// Workspace is an entry of Recent Workspaces.
type Workspace struct {
	// Key tells the frontend which workspace to open.
	Key string `json:"key"`
	// Label is what the menu shows.
	Label string `json:"label"`
}

// Service keeps Recent Workspaces in step with the frontend's list.
type Service struct {
	// mu serializes rebuilds of the menu. The main thread never waits for it: a rebuild
	// waits for the main thread to update the menu.
	mu     sync.Mutex
	root   *application.Menu // the app menu, rebuilt after a change
	recent *application.Menu // the Recent Workspaces submenu
	// itemsMu guards items, which the Dock menu reads on the main thread.
	itemsMu sync.Mutex
	items   []Workspace
	front   func() window.Target
	emit    func(to window.Target, name string, data any) // overridable for tests
}

// NewService creates the service. Attach adds its items to the menu.
func NewService() *Service {
	return &Service{
		front: func() window.Target { return nil },
		emit:  window.Emit,
	}
}

// Attach adds Recent Workspaces and Close Workspace to file, a submenu of root. front
// returns the window in front, or nil when there is none: that window gets the events.
//
//wails:ignore
func (s *Service) Attach(root, file *application.Menu, front func() window.Target) {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.root = root
	s.front = front
	file.AddSeparator()
	s.recent = file.AddSubmenu(RecentLabel)
	file.AddSeparator()
	file.Add(CloseWorkspaceLabel).OnClick(func(*application.Context) { s.closeWorkspace() })
	s.fill()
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

// WindowURL is the URL of a new window that opens the recent workspace with this key.
func WindowURL(key string) string {
	return "/?new&open=" + url.QueryEscape(key)
}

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

func (s *Service) openRecent(key string) { s.send(EventOpenRecent, key) }

func (s *Service) clearRecent() { s.send(EventClearRecent, "") }

func (s *Service) closeWorkspace() { s.send(EventCloseWorkspace, "") }

// send tells the window in front. With none, nobody is told: every window would act.
func (s *Service) send(name, data string) {
	if w := s.front(); w != nil {
		s.emit(w, name, data)
	}
}
