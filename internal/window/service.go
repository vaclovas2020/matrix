package window

import (
	"context"
	"slices"
	"sync"

	"github.com/wailsapp/wails/v3/pkg/application"
)

// EventCloseRequested asks a window whether it may close while it has unsaved files. It
// answers with AnswerClose.
const EventCloseRequested = "window:close-requested"

func init() {
	application.RegisterEvent[string](EventCloseRequested)
}

// Closable is a window the app can ask, bring to the front and close. application.Window
// satisfies it.
type Closable interface {
	Target
	Focus()
	Close()
}

// Service keeps a window with unsaved files open until the user lets it close, whether
// the window itself is closed or the app quits. The app quits by closing its windows
// one by one, so a Cancel in any of them stops the quit.
type Service struct {
	mu      sync.Mutex
	windows map[uint]Closable // open windows, by ID
	unsaved map[uint]bool     // windows that have unsaved files
	allowed map[uint]bool     // windows the user let close anyway
	used    uint              // the window that came to the front last
	menus   map[uint]MenuState
	// menuMu serializes showing a menu state in the app menu, which the main thread does.
	// The main thread never waits for it.
	menuMu    sync.Mutex
	menuShown *MenuState // what the app menu shows, nil before it shows anything
	onMenu    func(MenuState)
	// quitting is set while the app asks its windows whether it may quit.
	quitting bool
	quit     func()
	emit     func(to Target, name string, data any) // overridable for tests
}

// NewService creates the service. SetQuit must be called once the app exists.
func NewService() *Service {
	return &Service{
		windows: map[uint]Closable{},
		unsaved: map[uint]bool{},
		allowed: map[uint]bool{},
		menus:   map[uint]MenuState{},
		quit:    func() {},
		onMenu:  func(MenuState) {},
		emit:    Emit,
	}
}

// SetQuit sets how the app quits. Quitting asks ShouldQuit again.
//
//wails:ignore
func (s *Service) SetQuit(quit func()) { s.quit = quit }

// Add starts watching a new window.
//
//wails:ignore
func (s *Service) Add(w Closable) {
	s.mu.Lock()
	s.windows[w.ID()] = w
	s.mu.Unlock()
}

// MenuState is which items of the app menu a window can carry out now: those of the
// Edit menu that act on what has the focus, and those of the Git menu. AutoPull and
// AutoFetch are whether those items of the Git menu are checked.
type MenuState struct {
	Undo      bool `json:"undo"`
	Redo      bool `json:"redo"`
	Find      bool `json:"find"`
	Pull      bool `json:"pull"`
	Push      bool `json:"push"`
	Fetch     bool `json:"fetch"`
	AutoPull  bool `json:"autoPull"`
	AutoFetch bool `json:"autoFetch"`
}

// SetMenu sets how the app menu shows the menu state of the window in front.
//
//wails:ignore
func (s *Service) SetMenu(show func(MenuState)) { s.onMenu = show }

// Focused records that the window with this ID came to the front, and shows its menu
// state in the app menu.
//
//wails:ignore
func (s *Service) Focused(id uint) {
	s.mu.Lock()
	if _, open := s.windows[id]; open {
		s.used = id
	}
	s.mu.Unlock()
	s.showMenu()
}

// LastUsed returns the open window that came to the front last, or else the one opened
// last. It is nil when no window is open.
//
//wails:ignore
func (s *Service) LastUsed() Closable {
	s.mu.Lock()
	defer s.mu.Unlock()
	if w, open := s.windows[s.used]; open {
		return w
	}
	var last Closable
	for id, w := range s.windows {
		if last == nil || id > last.ID() {
			last = w
		}
	}
	return last
}

// SetMenuState records which items of the app menu the calling window can carry out now.
func (s *Service) SetMenuState(ctx context.Context, state MenuState) {
	s.setMenuState(ID(From(ctx)), state)
}

func (s *Service) setMenuState(id uint, state MenuState) {
	s.mu.Lock()
	_, open := s.windows[id]
	if open {
		s.menus[id] = state
	}
	s.mu.Unlock()
	if open {
		s.showMenu()
	}
}

// showMenu shows the menu state of the window in front in the app menu, if it changed.
func (s *Service) showMenu() {
	s.menuMu.Lock()
	defer s.menuMu.Unlock()
	s.mu.Lock()
	state := s.menus[s.used]
	s.mu.Unlock()
	if s.menuShown != nil && *s.menuShown == state {
		return
	}
	s.menuShown = &state
	s.onMenu(state)
}

// SetUnsaved records whether the calling window has unsaved files.
func (s *Service) SetUnsaved(ctx context.Context, unsaved bool) {
	s.setUnsaved(ID(From(ctx)), unsaved)
}

func (s *Service) setUnsaved(id uint, unsaved bool) {
	s.mu.Lock()
	defer s.mu.Unlock()
	if _, open := s.windows[id]; open {
		s.unsaved[id] = unsaved
	}
}

// UnsavedElsewhere reports whether a window other than the calling one has unsaved files.
func (s *Service) UnsavedElsewhere(ctx context.Context) bool {
	return s.unsavedElsewhere(ID(From(ctx)))
}

func (s *Service) unsavedElsewhere(id uint) bool {
	s.mu.Lock()
	defer s.mu.Unlock()
	for other, unsaved := range s.unsaved {
		if unsaved && other != id {
			return true
		}
	}
	return false
}

// Closing is called when a window is about to close. It reports whether to keep the
// window open; it then asks the window whether it may close.
//
//wails:ignore
func (s *Service) Closing(id uint) (keepOpen bool) {
	s.mu.Lock()
	defer s.mu.Unlock()
	w, open := s.windows[id]
	if !open {
		return false
	}
	if s.unsaved[id] && !s.allowed[id] {
		// Called on the main thread, which bringing a window to the front waits for.
		go s.ask(w)
		return true
	}
	delete(s.windows, id)
	delete(s.unsaved, id)
	delete(s.allowed, id)
	delete(s.menus, id)
	return false
}

// AnswerClose is the calling window's answer to EventCloseRequested: close it, or keep it
// open, which also stops the app from quitting.
func (s *Service) AnswerClose(ctx context.Context, closeIt bool) {
	s.answer(ID(From(ctx)), closeIt)
}

func (s *Service) answer(id uint, closeIt bool) {
	s.mu.Lock()
	w, open := s.windows[id]
	if !closeIt || !open {
		s.quitting = false
		s.mu.Unlock()
		return
	}
	s.allowed[id] = true
	quitting := s.quitting
	s.mu.Unlock()

	w.Close()
	s.mu.Lock()
	others := len(s.windows) > 0
	s.mu.Unlock()
	// The app quits by itself when its last window closes.
	if quitting && others {
		s.quit()
	}
}

// ShouldQuit reports whether the app may quit now. If a window has unsaved files, it asks
// that window first; once the window closes, the app tries to quit again.
//
//wails:ignore
func (s *Service) ShouldQuit() bool {
	s.mu.Lock()
	ids := make([]uint, 0, len(s.windows))
	for id := range s.windows {
		ids = append(ids, id)
	}
	slices.Sort(ids)
	var ask Closable
	for _, id := range ids {
		if s.unsaved[id] && !s.allowed[id] {
			ask = s.windows[id]
			break
		}
	}
	s.quitting = ask != nil
	s.mu.Unlock()
	if ask == nil {
		return true
	}
	// Called on the main thread, which bringing a window to the front waits for.
	go s.ask(ask)
	return false
}

func (s *Service) ask(w Closable) {
	w.Focus()
	s.emit(w, EventCloseRequested, "")
}
