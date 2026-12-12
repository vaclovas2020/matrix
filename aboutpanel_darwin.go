//go:build darwin

package main

/*
#cgo CFLAGS: -x objective-c
#cgo LDFLAGS: -framework Cocoa
#include <stdlib.h>
void showAboutPanel(char *version, char *build, char *credits);
*/
import "C"

// showAboutPanel opens the standard macOS About window with Matrix's version, its build
// number in brackets unless it is empty, and credits below them. An empty version
// shows the one in Info.plist. AppKit's own About item only shows what Info.plist says.
func showAboutPanel(version, build, credits string) {
	// The C function frees them.
	C.showAboutPanel(C.CString(version), C.CString(build), C.CString(credits))
}
