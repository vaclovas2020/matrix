//go:build !darwin

package main

// installDockMenu does nothing: only macOS has a Dock.
func installDockMenu(dockActions) {}
