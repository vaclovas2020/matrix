package about

import (
	"runtime"

	"golang.org/x/sys/unix"
)

// macOSName is the name and version of macOS, e.g. "macOS 26.1".
func macOSName() string {
	if v, err := unix.Sysctl("kern.osproductversion"); err == nil && v != "" {
		return "macOS " + v
	}
	return runtime.GOOS
}
