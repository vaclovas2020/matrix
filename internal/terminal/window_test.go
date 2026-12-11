package terminal

import (
	"sync"
	"testing"
	"time"

	"github.com/vaclovas2020/matrix/internal/window"
	"github.com/wailsapp/wails/v3/pkg/application"
)

// fakeWindow stands in for an app window; events are captured through emit instead.
type fakeWindow struct{ id uint }

func (w *fakeWindow) ID() uint                                    { return w.id }
func (w *fakeWindow) DispatchWailsEvent(*application.CustomEvent) {}

func TestEventsGoToTheWindowThatOpened(t *testing.T) {
	t.Setenv("SHELL", "/bin/sh")
	s := NewService(nil)
	t.Cleanup(func() { _ = s.ServiceShutdown() })

	var mu sync.Mutex
	got := map[string]window.Target{} // terminal ID → window its last event went to
	exited := make(chan string, 4)
	s.emit = func(to window.Target, _ string, data any) {
		mu.Lock()
		defer mu.Unlock()
		switch ev := data.(type) {
		case DataEvent:
			got[ev.ID] = to
		case ExitEvent:
			got[ev.ID] = to
			exited <- ev.ID
		}
	}

	one, two := &fakeWindow{id: 1}, &fakeWindow{id: 2}
	if err := s.open(one, OpenOptions{ID: "a", Kind: "local", Cwd: t.TempDir(), Command: "true"}); err != nil {
		t.Fatal(err)
	}
	if err := s.open(two, OpenOptions{ID: "b", Kind: "local", Cwd: t.TempDir(), Command: "true"}); err != nil {
		t.Fatal(err)
	}
	for range 2 {
		select {
		case <-exited:
		case <-time.After(10 * time.Second):
			t.Fatal("terminal did not exit")
		}
	}
	mu.Lock()
	defer mu.Unlock()
	if got["a"] != one || got["b"] != two {
		t.Fatalf("events went to %v, want each terminal's own window", got)
	}
}

func TestWindowClosedClosesItsTerminals(t *testing.T) {
	t.Setenv("SHELL", "/bin/sh")
	s := NewService(nil)
	t.Cleanup(func() { _ = s.ServiceShutdown() })
	r := newRecorder(s)

	if err := s.open(&fakeWindow{id: 1}, OpenOptions{ID: "a", Kind: "local", Cwd: t.TempDir()}); err != nil {
		t.Fatal(err)
	}
	if err := s.open(&fakeWindow{id: 2}, OpenOptions{ID: "b", Kind: "local", Cwd: t.TempDir()}); err != nil {
		t.Fatal(err)
	}

	s.WindowClosed(1)
	if ev := r.exit(t); ev.ID != "a" {
		t.Fatalf("exit for %q, want a", ev.ID)
	}
	if err := s.Write("a", "x"); err == nil {
		t.Error("the closed window's terminal still takes input")
	}
	if err := s.Write("b", "echo still-here\r"); err != nil {
		t.Fatalf("another window's terminal was closed: %v", err)
	}
	r.waitFor(t, "still-here")
}
