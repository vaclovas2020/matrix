//go:build darwin

package main

/*
#cgo CFLAGS: -x objective-c
#cgo LDFLAGS: -framework Cocoa
void installDockMenu(void);
*/
import "C"

// dockNewWindow is what the Dock menu's New Window item does.
var dockNewWindow func()

// installDockMenu adds New Window to the menu of the app's icon in the Dock. Call it
// before the app runs.
func installDockMenu(newWindow func()) {
	dockNewWindow = newWindow
	C.installDockMenu()
}

//export matrixDockNewWindow
func matrixDockNewWindow() {
	// AppKit calls this on the main thread, which opening a window waits for: don't block it.
	go dockNewWindow()
}
