//go:build !darwin

package about

import "runtime"

// macOSName is the system's name where it isn't macOS.
func macOSName() string { return runtime.GOOS }
