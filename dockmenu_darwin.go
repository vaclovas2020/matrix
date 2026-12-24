//go:build darwin

package main

/*
#cgo CFLAGS: -x objective-c
#cgo LDFLAGS: -framework Cocoa
void installDockMenu(void);
*/
import "C"

import "github.com/vaclovas2020/matrix/internal/menu"

// The build makes _cgo_export.h where an editor can't see it. This makes one for clangd,
// which compile_flags.txt points at it: run it again when an exported function changes.
// Only the header stays, as gofmt would list the Go files cgo makes with it.
//go:generate go tool cgo -objdir .cache/cgo dockmenu_darwin.go
//go:generate find .cache/cgo -type f ! -name _cgo_export.h -delete

// dock is what the Dock menu's items do. It is set once, before the app runs.
var dock dockActions

// What the Dock menu being built shows, so a click opens the entry that was shown even
// if the list changed meanwhile. Only the main thread uses them.
var (
	dockHosts []string
	dockShown []menu.Workspace
)

// installDockMenu adds the items of the File menu to the menu of the app's icon in the
// Dock. Call it before the app runs.
func installDockMenu(actions dockActions) {
	dock = actions
	C.installDockMenu()
}

// AppKit calls the click handlers on the main thread, which opening or closing a window
// waits for: they don't block it.

//export matrixDockNewWindow
func matrixDockNewWindow() { go dock.newWindow() }

//export matrixDockOpenLocal
func matrixDockOpenLocal() { go dock.openLocal() }

//export matrixDockClearRecent
func matrixDockClearRecent() { go dock.clearRecent() }

//export matrixDockCloseWorkspace
func matrixDockCloseWorkspace() { go dock.closeWorkspace() }

//export matrixDockCloseWindow
func matrixDockCloseWindow() { go dock.closeWindow() }

// matrixDockHostCount takes a snapshot of SSH Hosts for the Dock menu being built and
// returns how many there are.
//
//export matrixDockHostCount
func matrixDockHostCount() C.int {
	dockHosts = dock.hosts()
	return C.int(len(dockHosts))
}

// matrixDockHostLabel returns the alias of host i of the snapshot. The caller frees it.
//
//export matrixDockHostLabel
func matrixDockHostLabel(i C.int) *C.char {
	if i < 0 || int(i) >= len(dockHosts) {
		return C.CString("")
	}
	return C.CString(dockHosts[i])
}

//export matrixDockConnectHost
func matrixDockConnectHost(i C.int) {
	if i < 0 || int(i) >= len(dockHosts) {
		return
	}
	alias := dockHosts[i]
	go dock.connectHost(alias)
}

// matrixDockRecentCount takes a snapshot of Recent Workspaces for the Dock menu being
// built and returns how many there are.
//
//export matrixDockRecentCount
func matrixDockRecentCount() C.int {
	dockShown = dock.recent()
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
	go dock.openRecent(key)
}
