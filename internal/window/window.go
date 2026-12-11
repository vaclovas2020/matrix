// Package window ties work started from the frontend to the app window that asked for it,
// so its events go to that window alone and it can end when the window closes.
package window

import (
	"context"

	"github.com/wailsapp/wails/v3/pkg/application"
)

// Target is a window that events can be sent to. application.Window satisfies it.
type Target interface {
	ID() uint
	DispatchWailsEvent(event *application.CustomEvent)
}

// From returns the window that made a bound call, or nil when there is none (as in tests).
func From(ctx context.Context) Target {
	if ctx == nil {
		return nil
	}
	if w, ok := ctx.Value(application.WindowKey).(application.Window); ok && w != nil {
		return w
	}
	return nil
}

// ID returns the window's ID, or 0 for no window.
func ID(t Target) uint {
	if t == nil {
		return 0
	}
	return t.ID()
}

// Emit sends an event to t alone, or to every window when t is nil.
func Emit(t Target, name string, data any) {
	if t != nil {
		t.DispatchWailsEvent(&application.CustomEvent{Name: name, Data: data})
		return
	}
	if app := application.Get(); app != nil {
		app.Event.Emit(name, data)
	}
}
