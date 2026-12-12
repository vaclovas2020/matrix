//go:build darwin

package main

/*
#cgo CFLAGS: -x objective-c
#cgo LDFLAGS: -framework Cocoa
void installDockMenu(void);
*/
import "C"

import "github.com/vaclovas2020/matrix/internal/menu"

// What the Dock menu's items do. They are set once, before the app runs.
var (
	dockNewWindow  func()
	dockRecent     func() []menu.Workspace
	dockOpenRecent func(key string)
)

// dockShown is Recent Workspaces as the Dock menu shows it, so a click opens the entry
// that was shown even if the list changed meanwhile. Only the main thread uses it.
var dockShown []menu.Workspace

// installDockMenu adds New Window and Recent Workspaces to the menu of the app's icon in
// the Dock. Call it before the app runs.
func installDockMenu(newWindow func(), recent func() []menu.Workspace, openRecent func(key string)) {
	dockNewWindow = newWindow
	dockRecent = recent
	dockOpenRecent = openRecent
	C.installDockMenu()
}

//export matrixDockNewWindow
func matrixDockNewWindow() {
	// AppKit calls this on the main thread, which opening a window waits for: don't block it.
	go dockNewWindow()
}

// matrixDockRecentCount takes a snapshot of Recent Workspaces for the Dock menu being
// built and returns how many there are.
//
//export matrixDockRecentCount
func matrixDockRecentCount() C.int {
	dockShown = dockRecent()
	return C.int(len(dockShown))
}

// matrixDockRecentLabel returns the label of entry i of the snapshot. The caller frees it.
//
//export matrixDockRecentLabel
func matrixDockRecentLabel(i C.int) *C.char {
	if i < 0 || int(i) >= len(dockShown) {
		return C.CString("")
	}
	return C.CString(dockShown[i].Label)
}

//export matrixDockOpenRecent
func matrixDockOpenRecent(i C.int) {
	if i < 0 || int(i) >= len(dockShown) {
		return
	}
	key := dockShown[i].Key
	// As for New Window, don't block the main thread.
	go dockOpenRecent(key)
}
