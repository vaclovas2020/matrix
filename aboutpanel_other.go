//go:build !darwin

package main

// showAboutPanel does nothing: Matrix's About window is macOS's.
func showAboutPanel(string, string, string) {}
