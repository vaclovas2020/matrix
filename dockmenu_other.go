//go:build !darwin

package main

import "github.com/vaclovas2020/matrix/internal/menu"

// installDockMenu does nothing: only macOS has a Dock.
func installDockMenu(func(), func() []menu.Workspace, func(string)) {}
