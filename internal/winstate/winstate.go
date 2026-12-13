// Package winstate remembers the size, place and state (maximised or full screen) of the
// window the user last worked in, so the next launch opens the window the same way.
package winstate

import (
	"encoding/json"
	"os"
	"path/filepath"
	"sync"
	"time"

	"github.com/wailsapp/wails/v3/pkg/application"
	"github.com/wailsapp/wails/v3/pkg/events"
)

// State is how a window was left. X, Y, Width and Height are its frame when it was
// neither maximised nor full screen, in the coordinates of Window.Position: points, with
// (0,0) at the top left of the primary screen.
type State struct {
	X          int  `json:"x"`
	Y          int  `json:"y"`
	Width      int  `json:"width"`
	Height     int  `json:"height"`
	Maximised  bool `json:"maximised,omitempty"`
	Fullscreen bool `json:"fullscreen,omitempty"`
}

// Window is a window whose state can be read. application.Window satisfies it.
type Window interface {
	Position() (int, int)
	Size() (int, int)
	IsMaximised() bool
	IsFullscreen() bool
	IsMinimised() bool
}

// Tracked is a window the store follows. application.Window satisfies it.
type Tracked interface {
	Window
	OnWindowEvent(eventType events.WindowEventType, callback func(event *application.WindowEvent)) func()
	Maximise() application.Window
	Fullscreen() application.Window
}

// Changes are the window events after which the store reads the window again.
var Changes = []events.WindowEventType{
	events.Common.WindowDidResize,
	events.Common.WindowDidMove,
	events.Common.WindowMaximise,
	events.Common.WindowUnMaximise,
	events.Common.WindowFullscreen,
	events.Common.WindowUnFullscreen,
	// The window the user turns to is the one whose state the next launch gets.
	events.Common.WindowFocus,
}

// saveDelay is how long the store waits for a window to stop changing before it writes
// the file, as dragging the edge of a window resizes it many times a second.
const saveDelay = 500 * time.Millisecond

// Store keeps the state of the last window that changed and writes it to a file.
type Store struct {
	path  string
	delay time.Duration

	// reading is held while Record reads a window, so that of two Records the one
	// that reads later also stores later. Reading waits for the main thread, which
	// Flush may run on, so it is not mu.
	reading sync.Mutex

	mu    sync.Mutex
	state State
	known bool        // state was loaded or recorded
	dirty bool        // state is not written yet
	timer *time.Timer // pending write
}

// Open reads the state saved at path. A missing or broken file leaves the store empty;
// with no path, the state is kept only while the app runs.
func Open(path string) *Store {
	s := &Store{path: path, delay: saveDelay}
	if data, err := os.ReadFile(path); err == nil {
		var st State
		if json.Unmarshal(data, &st) == nil && st.Width > 0 && st.Height > 0 {
			s.state, s.known = st, true
		}
	}
	return s
}

// DefaultPath is where Matrix keeps the window state:
// ~/Library/Application Support/Matrix/window.json on macOS.
func DefaultPath() (string, error) {
	dir, err := os.UserConfigDir()
	if err != nil {
		return "", err
	}
	return filepath.Join(dir, "Matrix", "window.json"), nil
}

// Saved returns the last state, and whether there is one.
func (s *Store) Saved() (State, bool) {
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.state, s.known
}

// Record reads w's state and writes it out shortly after. A minimised window is left
// alone, and a maximised or full screen one keeps the frame recorded before, which is
// where it goes back to.
func (s *Store) Record(w Window) {
	s.reading.Lock()
	defer s.reading.Unlock()
	if w.IsMinimised() {
		return
	}
	full := w.IsFullscreen()
	// A full screen window counts as zoomed too.
	maxed := !full && w.IsMaximised()
	var x, y, width, height int
	if !full && !maxed {
		x, y = w.Position()
		width, height = w.Size()
	}

	s.mu.Lock()
	defer s.mu.Unlock()
	s.state.Fullscreen, s.state.Maximised = full, maxed
	if width > 0 && height > 0 {
		s.state.X, s.state.Y, s.state.Width, s.state.Height = x, y, width, height
	}
	if s.state.Width <= 0 || s.state.Height <= 0 {
		// Never seen in its normal frame: there is nothing to open a window with.
		return
	}
	s.known, s.dirty = true, true
	if s.timer == nil {
		s.timer = time.AfterFunc(s.delay, func() { _ = s.Flush() })
	} else {
		s.timer.Reset(s.delay)
	}
}

// Flush writes a state not written yet. The app calls it when it quits.
func (s *Store) Flush() error {
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.timer != nil {
		s.timer.Stop()
		s.timer = nil
	}
	if !s.dirty || s.path == "" {
		return nil
	}
	data, err := json.MarshalIndent(s.state, "", "  ")
	if err != nil {
		return err
	}
	if err := os.MkdirAll(filepath.Dir(s.path), 0o700); err != nil {
		return err
	}
	// Written whole and then moved in place, so quitting halfway leaves the old file.
	tmp := s.path + ".tmp"
	if err := os.WriteFile(tmp, append(data, '\n'), 0o600); err != nil {
		return err
	}
	if err := os.Rename(tmp, s.path); err != nil {
		return err
	}
	s.dirty = false
	return nil
}

// Track records w's state whenever it changes.
func (s *Store) Track(w Tracked) {
	for _, e := range Changes {
		w.OnWindowEvent(e, func(*application.WindowEvent) { s.Record(w) })
	}
}

// Apply opens a window with st: its frame goes into opts, when that frame is on one of
// screens (Screen.Bounds), and the window is maximised or made full screen once it shows.
// Without a screen to put it on, the window keeps the size and place in opts.
func Apply(opts *application.WebviewWindowOptions, st State, screens []application.Rect) (restore func(Tracked)) {
	if onScreen(st, screens) {
		opts.Width, opts.Height = max(st.Width, opts.MinWidth), max(st.Height, opts.MinHeight)
		opts.InitialPosition = application.WindowXY
		opts.X, opts.Y = st.X, st.Y
	}
	if !st.Maximised && !st.Fullscreen {
		return func(Tracked) {}
	}
	// Maximising before the window is placed would move the maximised window to the
	// frame's corner, so it waits until the window first comes to the front.
	return func(w Tracked) {
		var once sync.Once
		var off func()
		ready := make(chan struct{})
		off = w.OnWindowEvent(events.Common.WindowFocus, func(*application.WindowEvent) {
			once.Do(func() {
				<-ready
				off()
				if st.Fullscreen {
					w.Fullscreen()
				} else {
					w.Maximise()
				}
			})
		})
		close(ready)
	}
}

// onScreen reports whether the title bar of st's frame is on one of screens, enough of
// it to drag the window by.
func onScreen(st State, screens []application.Rect) bool {
	if st.Width <= 0 || st.Height <= 0 {
		return false
	}
	const grip = 40
	for _, r := range screens {
		left, right := max(st.X, r.X), min(st.X+st.Width, r.X+r.Width)
		if st.Y >= r.Y && st.Y < r.Y+r.Height && right-left >= grip {
			return true
		}
	}
	return false
}
