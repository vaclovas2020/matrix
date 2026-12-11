package sshconn

import (
	"sync"
	"testing"
	"time"

	"github.com/vaclovas2020/matrix/internal/testsshd"
	"github.com/vaclovas2020/matrix/internal/window"
	"github.com/wailsapp/wails/v3/pkg/application"
)

// fakeWindow stands in for an app window; events are captured through emit instead.
type fakeWindow struct{ id uint }

func (w *fakeWindow) ID() uint                                    { return w.id }
func (w *fakeWindow) DispatchWailsEvent(*application.CustomEvent) {}

// sent is an event as emit received it.
type sent struct {
	to   window.Target
	name string
}

func TestEventsGoToTheWindowThatConnected(t *testing.T) {
	isolateHome(t)
	old := keepAliveEvery
	keepAliveEvery = 20 * time.Millisecond
	t.Cleanup(func() { keepAliveEvery = old })
	srv := testsshd.Start(t, "alice", "pw")
	svc := newTestService(t)

	var mu sync.Mutex
	var events []sent
	dropped := make(chan struct{}, 1)
	emit = func(to window.Target, name string, data any) {
		mu.Lock()
		events = append(events, sent{to, name})
		mu.Unlock()
		switch p := data.(type) {
		case HostKeyPrompt:
			go svc.ConfirmHostKey(p.RequestID, true)
		case string:
			dropped <- struct{}{}
		}
	}

	win := &fakeWindow{id: 3}
	res := svc.connect(win, ConnectRequest{Host: "127.0.0.1", Port: srv.Port, User: "alice", Password: "pw"})
	if res.Connection == nil {
		t.Fatalf("connect failed: %+v", res)
	}
	srv.DropConnections()
	select {
	case <-dropped:
	case <-time.After(5 * time.Second):
		t.Fatal("dropped connection not reported")
	}

	mu.Lock()
	defer mu.Unlock()
	if len(events) != 2 || events[0].name != EventHostKey || events[1].name != EventDisconnected {
		t.Fatalf("events = %+v, want a host key prompt, then a drop", events)
	}
	for _, e := range events {
		if e.to != win {
			t.Errorf("%s went to %v, want the window that connected", e.name, e.to)
		}
	}
}

func TestWindowClosedClosesItsConnections(t *testing.T) {
	home := isolateHome(t)
	srv := testsshd.Start(t, "alice", "pw")
	trust(t, home, srv)
	svc := newTestService(t)
	emit = func(_ window.Target, name string, _ any) {
		if name == EventDisconnected {
			t.Error("closing a window must not report its connections as dropped")
		}
	}

	req := ConnectRequest{Host: "127.0.0.1", Port: srv.Port, User: "alice", Password: "pw"}
	first := svc.connect(&fakeWindow{id: 1}, req)
	second := svc.connect(&fakeWindow{id: 2}, req)
	if first.Connection == nil || second.Connection == nil {
		t.Fatalf("connect failed: %+v %+v", first, second)
	}

	svc.WindowClosed(1)
	if _, err := svc.reg.Get(first.Connection.ID); err == nil {
		t.Error("the closed window's connection is still open")
	}
	if _, err := svc.reg.Get(second.Connection.ID); err != nil {
		t.Errorf("another window's connection was closed: %v", err)
	}

	svc.WindowClosed(2)
	if n := len(svc.Connections()); n != 0 {
		t.Fatalf("connections = %d, want 0", n)
	}
}
