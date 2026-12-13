// Package about describes the running build and what it was made with, for the
// About Matrix tab.
package about

import (
	"os"
	"path/filepath"
	"regexp"
	"runtime"
	"runtime/debug"
	"strings"
)

const wailsModule = "github.com/wailsapp/wails/v3"

var (
	releaseVersion = regexp.MustCompile(`^\d+\.\d+\.\d+`)
	plistVersion   = regexp.MustCompile(`<key>CFBundleShortVersionString</key>\s*<string>([^<]*)</string>`)
)

// Info is what the About Matrix tab shows.
type Info struct {
	// Version is a release's version, or for a development build the one in the app
	// bundle's Info.plist. Empty if unknown.
	Version string `json:"version"`
	// Build is "dev" for a development build, else empty.
	Build string `json:"build"`
	Wails string `json:"wails"` // version of the Wails module built in, "" if unknown
	Go    string `json:"go"`    // Go release, e.g. "1.25.4"
	OS    string `json:"os"`    // e.g. "macOS 26.1"
	Arch  string `json:"arch"`  // architecture the app runs as, as Macs name it: "Apple silicon"
}

// Hooks for tests.
var (
	readBuildInfo = debug.ReadBuildInfo
	systemName    = macOSName
	executable    = os.Executable
)

// Service tells the frontend about the running build.
type Service struct {
	version string
}

// NewService creates the service for the version the build was stamped with: a release's
// version, or "dev".
func NewService(version string) *Service { return &Service{version: version} }

// Info describes this build and the system it runs on.
func (s *Service) Info() Info {
	info := Current()
	if releaseVersion.MatchString(s.version) {
		info.Version = s.version
	} else {
		info.Version, info.Build = bundleVersion(), "dev"
	}
	return info
}

// Current describes what this build was made with and the system it runs on.
func Current() Info {
	info := Info{
		Go:   strings.TrimPrefix(runtime.Version(), "go"),
		OS:   systemName(),
		Arch: archName(runtime.GOARCH),
	}
	if bi, ok := readBuildInfo(); ok {
		for _, dep := range bi.Deps {
			if dep.Path != wailsModule {
				continue
			}
			if dep.Replace != nil {
				dep = dep.Replace
			}
			info.Wails = dep.Version
		}
	}
	return info
}

// bundleVersion is the version in the Info.plist of the app bundle the running
// executable is in (Matrix.app/Contents/MacOS/matrix), or "" if there is none.
func bundleVersion() string {
	exe, err := executable()
	if err != nil {
		return ""
	}
	plist, err := os.ReadFile(filepath.Join(filepath.Dir(exe), "..", "Info.plist"))
	if err != nil {
		return ""
	}
	if m := plistVersion.FindSubmatch(plist); m != nil {
		return string(m[1])
	}
	return ""
}

// archName names an architecture as Macs do.
func archName(arch string) string {
	switch arch {
	case "arm64":
		return "Apple silicon"
	case "amd64":
		return "Intel"
	}
	return arch
}
