package winstate

import (
	"os"
	"path/filepath"
	"slices"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/wailsapp/wails/v3/pkg/application"
	"github.com/wailsapp/wails/v3/pkg/events"
)

type fakeWindow struct {
	mu                        sync.Mutex
	x, y, width, height       int
	maxed, full, mini         bool
	listeners                 map[events.WindowEventType][]func(*application.WindowEvent)
	maximised, madeFullscreen int
}

func newFake(x, y, width, height int) *fakeWindow {
	return &fakeWindow{x: x, y: y, width: width, height: height,
		listeners: map[events.WindowEventType][]func(*application.WindowEvent){}}
}

func (f *fakeWindow) Position() (int, int) { f.mu.Lock(); defer f.mu.Unlock(); return f.x, f.y }
func (f *fakeWindow) Size() (int, int)     { f.mu.Lock(); defer f.mu.Unlock(); return f.width, f.height }
func (f *fakeWindow) IsMaximised() bool    { f.mu.Lock(); defer f.mu.Unlock(); return f.maxed }
func (f *fakeWindow) IsFullscreen() bool   { f.mu.Lock(); defer f.mu.Unlock(); return f.full }
func (f *fakeWindow) IsMinimised() bool    { f.mu.Lock(); defer f.mu.Unlock(); return f.mini }

func (f *fakeWindow) Maximise() application.Window {
	f.mu.Lock()
	defer f.mu.Unlock()
	f.maximised++
	return nil
}

func (f *fakeWindow) Fullscreen() application.Window {
	f.mu.Lock()
	defer f.mu.Unlock()
	f.madeFullscreen++
	return nil
}

func (f *fakeWindow) OnWindowEvent(e events.WindowEventType, cb func(*application.WindowEvent)) func() {
	f.mu.Lock()
	defer f.mu.Unlock()
	f.listeners[e] = append(f.listeners[e], cb)
	i := len(f.listeners[e]) - 1
	return func() {
		f.mu.Lock()
		defer f.mu.Unlock()
		f.listeners[e][i] = nil
	}
}

// fire calls the listeners of e, as Wails does, outside the window's lock.
func (f *fakeWindow) fire(e events.WindowEventType) {
	f.mu.Lock()
	cbs := slices.Clone(f.listeners[e])
	f.mu.Unlock()
	for _, cb := range cbs {
		if cb != nil {
			cb(application.NewWindowEvent())
		}
	}
}

func (f *fakeWindow) set(fn func(*fakeWindow)) { f.mu.Lock(); fn(f); f.mu.Unlock() }

func readState(t *testing.T, path string) State {
	t.Helper()
	s := Open(path)
	st, ok := s.Saved()
	if !ok {
		t.Fatalf("no state saved at %s", path)
	}
	return st
}

func TestRecordAndFlushRoundTrip(t *testing.T) {
	path := filepath.Join(t.TempDir(), "Matrix", "window.json")
	s := Open(path)
	if _, ok := s.Saved(); ok {
		t.Fatal("a new store has a state")
	}
	s.Record(newFake(10, 20, 1200, 800))
	if err := s.Flush(); err != nil {
		t.Fatal(err)
	}
	if got, want := readState(t, path), (State{X: 10, Y: 20, Width: 1200, Height: 800}); got != want {
		t.Fatalf("saved %+v, want %+v", got, want)
	}
	if _, err := os.Stat(path + ".tmp"); !os.IsNotExist(err) {
		t.Fatalf("temporary file left behind: %v", err)
	}
}

func TestMaximisedAndFullscreenKeepTheNormalFrame(t *testing.T) {
	path := filepath.Join(t.TempDir(), "window.json")
	s := Open(path)
	w := newFake(10, 20, 1200, 800)
	s.Record(w)

	w.set(func(f *fakeWindow) { f.maxed, f.x, f.y, f.width, f.height = true, 0, 0, 1728, 1080 })
	s.Record(w)
	if got, want := s.mustSaved(t), (State{X: 10, Y: 20, Width: 1200, Height: 800, Maximised: true}); got != want {
		t.Fatalf("maximised: %+v, want %+v", got, want)
	}

	// macOS reports a full screen window as zoomed too.
	w.set(func(f *fakeWindow) { f.full = true })
	s.Record(w)
	if got, want := s.mustSaved(t), (State{X: 10, Y: 20, Width: 1200, Height: 800, Fullscreen: true}); got != want {
		t.Fatalf("full screen: %+v, want %+v", got, want)
	}

	w.set(func(f *fakeWindow) { f.full, f.maxed, f.x, f.y, f.width, f.height = false, false, 30, 40, 900, 600 })
	s.Record(w)
	if got, want := s.mustSaved(t), (State{X: 30, Y: 40, Width: 900, Height: 600}); got != want {
		t.Fatalf("back to normal: %+v, want %+v", got, want)
	}
}

func (s *Store) mustSaved(t *testing.T) State {
	t.Helper()
	st, ok := s.Saved()
	if !ok {
		t.Fatal("no state")
	}
	return st
}

func TestMinimisedWindowIsIgnored(t *testing.T) {
	s := Open(filepath.Join(t.TempDir(), "window.json"))
	w := newFake(10, 20, 1200, 800)
	w.mini = true
	s.Record(w)
	if _, ok := s.Saved(); ok {
		t.Fatal("a minimised window was recorded")
	}
}

func TestMaximisedWithoutAFrameIsNotRecorded(t *testing.T) {
	path := filepath.Join(t.TempDir(), "window.json")
	s := Open(path)
	w := newFake(0, 0, 1728, 1080)
	w.maxed = true
	s.Record(w)
	if _, ok := s.Saved(); ok {
		t.Fatal("a state without a frame was recorded")
	}
	if err := s.Flush(); err != nil {
		t.Fatal(err)
	}
	if _, err := os.Stat(path); !os.IsNotExist(err) {
		t.Fatalf("file written: %v", err)
	}
}

func TestOpenIgnoresBrokenFiles(t *testing.T) {
	dir := t.TempDir()
	for name, content := range map[string]string{
		"garbage": "not json",
		"empty":   `{"x": 1, "y": 2, "width": 0, "height": 0}`,
	} {
		path := filepath.Join(dir, name)
		if err := os.WriteFile(path, []byte(content), 0o600); err != nil {
			t.Fatal(err)
		}
		if _, ok := Open(path).Saved(); ok {
			t.Errorf("%s: loaded a state", name)
		}
	}
}

func TestRecordWritesAfterADelay(t *testing.T) {
	path := filepath.Join(t.TempDir(), "window.json")
	s := Open(path)
	s.delay = 10 * time.Millisecond
	w := newFake(1, 2, 1000, 700)
	s.Record(w)
	w.set(func(f *fakeWindow) { f.width = 1100 })
	s.Record(w) // resets the pending write
	deadline := time.Now().Add(5 * time.Second)
	for {
		if data, err := os.ReadFile(path); err == nil && strings.Contains(string(data), "1100") {
			break
		}
		if time.Now().After(deadline) {
			t.Fatal("the state was never written")
		}
		time.Sleep(5 * time.Millisecond)
	}
	if got, want := readState(t, path), (State{X: 1, Y: 2, Width: 1100, Height: 700}); got != want {
		t.Fatalf("saved %+v, want %+v", got, want)
	}
}

func TestFlushWithNothingToWrite(t *testing.T) {
	path := filepath.Join(t.TempDir(), "window.json")
	if err := Open(path).Flush(); err != nil {
		t.Fatal(err)
	}
	if _, err := os.Stat(path); !os.IsNotExist(err) {
		t.Fatalf("file written: %v", err)
	}
	// Without a path the state is only kept in memory.
	s := Open("")
	s.Record(newFake(1, 2, 1000, 700))
	if err := s.Flush(); err != nil {
		t.Fatal(err)
	}
}

func TestFlushReportsWriteErrors(t *testing.T) {
	dir := t.TempDir()
	file := filepath.Join(dir, "file")
	if err := os.WriteFile(file, nil, 0o600); err != nil {
		t.Fatal(err)
	}
	// The folder for the state is a file.
	s := Open(filepath.Join(file, "window.json"))
	s.Record(newFake(1, 2, 1000, 700))
	if err := s.Flush(); err == nil {
		t.Fatal("no error for a folder that is a file")
	}

	// The state file is a folder with something in it.
	path := filepath.Join(dir, "taken")
	if err := os.MkdirAll(filepath.Join(path, "x"), 0o700); err != nil {
		t.Fatal(err)
	}
	s = Open(path)
	s.Record(newFake(1, 2, 1000, 700))
	if err := s.Flush(); err == nil {
		t.Fatal("no error for a state file that is a folder")
	}

	// The temporary file can't be written.
	tmp := filepath.Join(dir, "blocked")
	if err := os.MkdirAll(filepath.Join(tmp+".tmp", "x"), 0o700); err != nil {
		t.Fatal(err)
	}
	s = Open(tmp)
	s.Record(newFake(1, 2, 1000, 700))
	if err := s.Flush(); err == nil {
		t.Fatal("no error for a temporary file that can't be written")
	}
}

func TestDefaultPath(t *testing.T) {
	t.Setenv("HOME", "/Users/someone")
	t.Setenv("XDG_CONFIG_HOME", "/Users/someone/.config")
	path, err := DefaultPath()
	if err != nil {
		t.Fatal(err)
	}
	if filepath.Base(path) != "window.json" || filepath.Base(filepath.Dir(path)) != "Matrix" {
		t.Fatalf("path %q", path)
	}
	t.Setenv("HOME", "")
	t.Setenv("XDG_CONFIG_HOME", "")
	if _, err := DefaultPath(); err == nil {
		t.Fatal("no error without a home folder")
	}
}

func TestTrackRecordsOnChanges(t *testing.T) {
	s := Open("")
	w := newFake(1, 2, 1000, 700)
	s.Track(w)
	for _, e := range Changes {
		if len(w.listeners[e]) != 1 {
			t.Fatalf("event %d: %d listeners", e, len(w.listeners[e]))
		}
	}
	w.fire(events.Common.WindowDidResize)
	if got, want := s.mustSaved(t), (State{X: 1, Y: 2, Width: 1000, Height: 700}); got != want {
		t.Fatalf("saved %+v, want %+v", got, want)
	}
	w.set(func(f *fakeWindow) { f.full = true })
	w.fire(events.Common.WindowFullscreen)
	if st := s.mustSaved(t); !st.Fullscreen {
		t.Fatalf("full screen not recorded: %+v", st)
	}
}

var screens = []application.Rect{
	{X: 0, Y: 0, Width: 1728, Height: 1117},
	{X: 1728, Y: -200, Width: 2560, Height: 1440},
}

func baseOptions() application.WebviewWindowOptions {
	return application.WebviewWindowOptions{Width: 1400, Height: 900, MinWidth: 800, MinHeight: 500}
}

func TestApplyPutsTheFrameOnScreen(t *testing.T) {
	opts := baseOptions()
	restore := Apply(&opts, State{X: 1800, Y: 0, Width: 1600, Height: 1000}, screens)
	if opts.InitialPosition != application.WindowXY || opts.X != 1800 || opts.Y != 0 ||
		opts.Width != 1600 || opts.Height != 1000 {
		t.Fatalf("options %+v", opts)
	}
	w := newFake(0, 0, 0, 0)
	restore(w)
	if len(w.listeners[events.Common.WindowFocus]) != 0 {
		t.Fatal("a normal window waits to be maximised")
	}
}

func TestApplyKeepsTheMinimumSize(t *testing.T) {
	opts := baseOptions()
	Apply(&opts, State{X: 10, Y: 10, Width: 300, Height: 200}, screens)
	if opts.Width != 800 || opts.Height != 500 {
		t.Fatalf("size %dx%d", opts.Width, opts.Height)
	}
}

func TestApplyIgnoresAFrameOffScreen(t *testing.T) {
	for name, st := range map[string]State{
		"gone screen":     {X: 5000, Y: 100, Width: 1200, Height: 800},
		"above":           {X: 100, Y: -900, Width: 1200, Height: 800},
		"only an edge":    {X: -1180, Y: 100, Width: 1200, Height: 800},
		"no size":         {X: 100, Y: 100},
		"below the first": {X: 100, Y: 1117, Width: 1200, Height: 800},
	} {
		opts := baseOptions()
		Apply(&opts, st, screens)
		if opts.InitialPosition != application.WindowCentered || opts.Width != 1400 || opts.Height != 900 {
			t.Errorf("%s: options %+v", name, opts)
		}
	}
}

func TestApplyMaximisesOnceShown(t *testing.T) {
	opts := baseOptions()
	restore := Apply(&opts, State{X: 10, Y: 10, Width: 1200, Height: 800, Maximised: true}, screens)
	if opts.Width != 1200 || opts.X != 10 {
		t.Fatalf("the normal frame was not applied: %+v", opts)
	}
	w := newFake(10, 10, 1200, 800)
	restore(w)
	if w.maximised != 0 {
		t.Fatal("maximised before it showed")
	}
	w.fire(events.Common.WindowFocus)
	w.fire(events.Common.WindowFocus)
	if w.maximised != 1 || w.madeFullscreen != 0 {
		t.Fatalf("maximised %d times, made full screen %d times", w.maximised, w.madeFullscreen)
	}
}

func TestApplyMakesFullscreenOnceShown(t *testing.T) {
	opts := baseOptions()
	restore := Apply(&opts, State{X: 10, Y: 10, Width: 1200, Height: 800, Fullscreen: true}, screens)
	w := newFake(10, 10, 1200, 800)
	restore(w)
	w.fire(events.Common.WindowFocus)
	w.fire(events.Common.WindowFocus)
	if w.madeFullscreen != 1 || w.maximised != 0 {
		t.Fatalf("made full screen %d times, maximised %d times", w.madeFullscreen, w.maximised)
	}
}
