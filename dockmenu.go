package main

import "github.com/vaclovas2020/matrix/internal/menu"

// dockActions are what the items of the Dock menu do. The menu has the items of the File
// menu. Those that open something open it in a new window, as no window is in front while
// the Dock is used; the others act on the window used last.
type dockActions struct {
	newWindow      func()
	openLocal      func()
	hosts          func() []string
	connectHost    func(alias string)
	recent         func() []menu.Workspace
	openRecent     func(key string)
	clearRecent    func()
	closeWorkspace func()
	closeWindow    func()
}
