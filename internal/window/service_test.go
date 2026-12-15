package window

import (
	"context"
	"sync"
	"testing"
	"time"
)

// win is a window whose Close runs the service's close hook, as the app does.
type win struct {
	fake
	svc     *Service
	focused bool
	closed  bool
}

func (w *win) Focus() { w.focused = true }

func (w *win) Close() { w.closed = !w.svc.Closing(w.id) }

// harness is a service with windows, recording the close requests and quits.
type harness struct {
	svc   *Service
	mu    sync.Mutex
	asked []uint
	quits int
}

func newHarness(t *testing.T, n int) (*harness, []*win) {
	t.Helper()
	h := &harness{svc: NewService()}
	h.svc.emit = func(to Target, name string, _ any) {
		if name != EventCloseRequested {
			t.Errorf("unexpected event %s", name)
		}
		h.mu.Lock()
		h.asked = append(h.asked, to.ID())
		h.mu.Unlock()
	}
	h.svc.SetQuit(func() {
		h.mu.Lock()
		h.quits++
		h.mu.Unlock()
		h.svc.ShouldQuit()
	})
	var wins []*win
	for i := range n {
		w := &win{fake: fake{id: uint(i + 1)}, svc: h.svc}
		h.svc.Add(w)
		wins = append(wins, w)
	}
	return h, wins
}

// waitAsked waits until the windows with these IDs have been asked, in this order.
func (h *harness) waitAsked(t *testing.T, ids ...uint) {
	t.Helper()
	deadline := time.Now().Add(2 * time.Second)
	for {
		h.mu.Lock()
		got := append([]uint(nil), h.asked...)
		h.mu.Unlock()
		if len(got) >= len(ids) {
			for i := range ids {
				if got[i] != ids[i] {
					t.Fatalf("asked %v, want %v", got, ids)
				}
			}
			if len(got) > len(ids) {
				t.Fatalf("asked %v, want %v", got, ids)
			}
			return
		}
		if time.Now().After(deadline) {
			t.Fatalf("asked %v, want %v", got, ids)
		}
		time.Sleep(5 * time.Millisecond)
	}
}

func TestWindowWithoutUnsavedFilesCloses(t *testing.T) {
	h, w := newHarness(t, 1)
	h.svc.setUnsaved(1, true)
	h.svc.setUnsaved(1, false)
	w[0].Close()
	if !w[0].closed {
		t.Fatal("kept open a window with nothing unsaved")
	}
	if h.svc.Closing(1) {
		t.Error("kept open a window that is already closed")
	}
	h.svc.setUnsaved(1, true) // a closed window's report is ignored
	if len(h.svc.unsaved) != 0 {
		t.Errorf("unsaved = %v, want nothing for closed windows", h.svc.unsaved)
	}
}

func TestWindowWithUnsavedFilesAsksFirst(t *testing.T) {
	h, w := newHarness(t, 1)
	h.svc.setUnsaved(1, true)

	w[0].Close()
	if w[0].closed {
		t.Fatal("closed a window with unsaved files without asking")
	}
	h.waitAsked(t, 1)
	if !w[0].focused {
		t.Error("the window wasn't brought to the front to ask")
	}

	h.svc.answer(1, false) // Cancel
	if w[0].closed {
		t.Fatal("closed after Cancel")
	}

	w[0].Close()
	h.waitAsked(t, 1, 1)
	h.svc.answer(1, true) // Save All or Discard
	if !w[0].closed {
		t.Fatal("still open after the user let it close")
	}
	if h.quits != 0 {
		t.Error("closing one window quit the app")
	}
}

func TestQuitWithoutUnsavedFiles(t *testing.T) {
	h, _ := newHarness(t, 2)
	if !h.svc.ShouldQuit() {
		t.Fatal("refused to quit with nothing unsaved")
	}
	if len(h.asked) != 0 {
		t.Errorf("asked %v, want no window", h.asked)
	}
}

func TestQuitAsksEachWindowWithUnsavedFilesInTurn(t *testing.T) {
	h, w := newHarness(t, 3)
	h.svc.setUnsaved(1, true)
	h.svc.setUnsaved(3, true)

	if h.svc.ShouldQuit() {
		t.Fatal("quit with unsaved files")
	}
	h.waitAsked(t, 1)
	h.svc.answer(1, true)
	if !w[0].closed {
		t.Fatal("first window still open")
	}
	// The app tries again and asks the next one.
	h.waitAsked(t, 1, 3)
	h.svc.answer(3, true)
	if !w[2].closed || w[1].closed {
		t.Fatalf("closed = %v %v %v, want windows 1 and 3", w[0].closed, w[1].closed, w[2].closed)
	}
	if h.quits != 2 {
		t.Fatalf("quits = %d, want 2", h.quits)
	}
	if !h.svc.ShouldQuit() {
		t.Fatal("refused to quit once everything was answered")
	}
}

func TestCancelStopsTheQuit(t *testing.T) {
	h, w := newHarness(t, 2)
	h.svc.setUnsaved(1, true)
	h.svc.setUnsaved(2, true)

	h.svc.ShouldQuit()
	h.waitAsked(t, 1)
	h.svc.answer(1, false)
	if w[0].closed || w[1].closed || h.quits != 0 {
		t.Fatal("Cancel didn't stop the quit")
	}
	// Closing the other window later doesn't carry on quitting.
	w[1].Close()
	h.waitAsked(t, 1, 2)
	h.svc.answer(2, true)
	if !w[1].closed || h.quits != 0 {
		t.Fatalf("closed = %v, quits = %d", w[1].closed, h.quits)
	}
}

func TestLastWindowQuitsByItself(t *testing.T) {
	h, w := newHarness(t, 1)
	h.svc.setUnsaved(1, true)
	h.svc.ShouldQuit()
	h.waitAsked(t, 1)
	h.svc.answer(1, true)
	if !w[0].closed {
		t.Fatal("window still open")
	}
	if h.quits != 0 {
		t.Error("quit again after the last window closed, which quits the app by itself")
	}
}

func TestBoundMethodsWithoutWindow(t *testing.T) {
	svc := NewService()
	svc.quit() // the default does nothing
	svc.SetUnsaved(context.Background(), true)
	svc.AnswerClose(context.Background(), true)
	if len(svc.unsaved) != 0 {
		t.Errorf("unsaved = %v, want nothing without a window", svc.unsaved)
	}
}

func TestUnsavedElsewhere(t *testing.T) {
	h, _ := newHarness(t, 2)
	h.svc.setUnsaved(1, true)
	if h.svc.unsavedElsewhere(1) {
		t.Error("counted the calling window's own files")
	}
	if !h.svc.unsavedElsewhere(2) {
		t.Error("missed another window's unsaved files")
	}
	if !h.svc.UnsavedElsewhere(context.Background()) {
		t.Error("without a window, every window counts")
	}
}

func TestLastUsed(t *testing.T) {
	h, w := newHarness(t, 3)
	if got := h.svc.LastUsed(); got != w[2] {
		t.Fatalf("with none focused: %v, want the window opened last", got)
	}
	h.svc.Focused(1)
	if got := h.svc.LastUsed(); got != w[0] {
		t.Fatalf("LastUsed = %v, want window 1", got)
	}
	h.svc.Focused(9) // not a window: ignored
	if got := h.svc.LastUsed(); got != w[0] {
		t.Fatalf("after an unknown window: %v, want window 1", got)
	}
	w[0].Close()
	if got := h.svc.LastUsed(); got != w[2] {
		t.Fatalf("after it closed: %v, want the window opened last", got)
	}
	w[1].Close()
	w[2].Close()
	if got := h.svc.LastUsed(); got != nil {
		t.Fatalf("with no window open: %v", got)
	}
}

func TestAppMenuShowsTheWindowInFront(t *testing.T) {
	h, w := newHarness(t, 2)
	var shown []MenuState
	h.svc.SetMenu(func(st MenuState) { shown = append(shown, st) })
	undo := MenuState{Undo: true, Find: true, Pull: true}
	find := MenuState{Find: true, Fetch: true, AutoPull: true, AutoFetch: true}

	h.svc.Focused(1)
	h.svc.setMenuState(1, undo)
	h.svc.setMenuState(1, undo) // unchanged: not shown again
	h.svc.setMenuState(2, find) // not in front
	h.svc.setMenuState(9, undo) // not a window
	h.svc.Focused(2)
	h.svc.Focused(2)
	w[1].Close()
	// The closed window's state is gone, and the window in front is gone with it.
	h.svc.Focused(1)
	want := []MenuState{{}, undo, find, undo}
	if len(shown) != len(want) {
		t.Fatalf("shown %v, want %v", shown, want)
	}
	for i := range want {
		if shown[i] != want[i] {
			t.Fatalf("shown %v, want %v", shown, want)
		}
	}
	if _, kept := h.svc.menus[2]; kept {
		t.Error("kept the menu state of a closed window")
	}
}

func TestSetMenuStateWithoutWindow(t *testing.T) {
	s := NewService()
	s.SetMenuState(context.Background(), MenuState{Undo: true})
	if len(s.menus) != 0 {
		t.Errorf("menus = %v, want nothing", s.menus)
	}
}
