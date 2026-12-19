package window

import (
	"context"
	"testing"

	"github.com/wailsapp/wails/v3/pkg/application"
)

// fake records the events sent to it.
type fake struct {
	id     uint
	events []*application.CustomEvent
}

func (f *fake) ID() uint { return f.id }

func (f *fake) DispatchWailsEvent(e *application.CustomEvent) { f.events = append(f.events, e) }

func TestFromWithoutWindow(t *testing.T) {
	var none context.Context // a nil context is what a direct Go call may pass
	if From(none) != nil {
		t.Error("nil context: want no window")
	}
	if From(context.Background()) != nil {
		t.Error("plain context: want no window")
	}
	ctx := context.WithValue(context.Background(), application.WindowKey, "not a window")
	if From(ctx) != nil {
		t.Error("wrong value type: want no window")
	}
}

func TestID(t *testing.T) {
	if ID(nil) != 0 {
		t.Error("no window: want 0")
	}
	if ID(&fake{id: 7}) != 7 {
		t.Error("want the window's ID")
	}
}

func TestEmitToOneWindow(t *testing.T) {
	w := &fake{id: 1}
	Emit(w, "x:y", 42)
	if len(w.events) != 1 || w.events[0].Name != "x:y" || w.events[0].Data != 42 {
		t.Fatalf("events = %+v", w.events)
	}
}

func TestEmitWithoutApp(t *testing.T) {
	Emit(nil, "x:y", 1) // no app running: dropped without a panic
}
