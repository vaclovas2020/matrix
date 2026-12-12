// Package about describes what the running build was made with, for the
// About window.
package about

import (
	"fmt"
	"regexp"
	"runtime"
	"runtime/debug"
	"strings"
)

const wailsModule = "github.com/wailsapp/wails/v3"

var releaseVersion = regexp.MustCompile(`^\d+\.\d+\.\d+`)

// Versions is what the About window shows as the version of a build that reports
// version as its own: a release's version, with no build number. A development build
// ("dev") shows the version in Info.plist instead, which appVersion leaves empty for,
// with "dev" as the build number: "1.0.0 (dev)".
func Versions(version string) (appVersion, build string) {
	if releaseVersion.MatchString(version) {
		return version, ""
	}
	return "", "dev"
}

// Info is what the About window shows below the app's name and version.
type Info struct {
	Wails string // version of the Wails module built in, "" if unknown
	Go    string // Go release, e.g. "1.25.4"
	OS    string // e.g. "macOS 26.1"
	Arch  string // architecture the app runs as, e.g. "arm64"
}

// Hooks for tests.
var (
	readBuildInfo = debug.ReadBuildInfo
	systemName    = macOSName
)

// Current describes this build and the system it runs on.
func Current() Info {
	info := Info{
		Go:   strings.TrimPrefix(runtime.Version(), "go"),
		OS:   systemName(),
		Arch: runtime.GOARCH,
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

// Credits is the text the About window shows below the version, one line each.
func (i Info) Credits() string {
	var lines []string
	if i.Wails != "" {
		lines = append(lines, "Wails "+i.Wails)
	}
	lines = append(lines, "Go "+i.Go, fmt.Sprintf("%s (%s)", i.OS, archName(i.Arch)))
	return strings.Join(lines, "\n")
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
