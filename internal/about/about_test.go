package about

import (
	"runtime"
	"runtime/debug"
	"strings"
	"testing"
)

func TestCurrent(t *testing.T) {
	readBuildInfo = func() (*debug.BuildInfo, bool) {
		return &debug.BuildInfo{Deps: []*debug.Module{
			{Path: "golang.org/x/sys", Version: "v0.30.0"},
			{Path: wailsModule, Version: "v3.1.0"},
		}}, true
	}
	systemName = func() string { return "macOS 26.1" }
	t.Cleanup(func() { readBuildInfo, systemName = debug.ReadBuildInfo, macOSName })

	got := Current()
	want := Info{Wails: "v3.1.0", Go: strings.TrimPrefix(runtime.Version(), "go"), OS: "macOS 26.1", Arch: runtime.GOARCH}
	if got != want {
		t.Fatalf("got %+v, want %+v", got, want)
	}
}

func TestCurrentWithReplacedOrMissingWails(t *testing.T) {
	t.Cleanup(func() { readBuildInfo = debug.ReadBuildInfo })
	readBuildInfo = func() (*debug.BuildInfo, bool) {
		return &debug.BuildInfo{Deps: []*debug.Module{
			{Path: wailsModule, Version: "v3.1.0", Replace: &debug.Module{Path: "../wails", Version: "v3.2.0-fork"}},
		}}, true
	}
	if got := Current().Wails; got != "v3.2.0-fork" {
		t.Errorf("replaced: got %q", got)
	}
	readBuildInfo = func() (*debug.BuildInfo, bool) { return nil, false }
	if got := Current().Wails; got != "" {
		t.Errorf("no build info: got %q", got)
	}
}

func TestMacOSName(t *testing.T) {
	name := macOSName()
	if runtime.GOOS == "darwin" && !strings.HasPrefix(name, "macOS ") || runtime.GOOS != "darwin" && name != runtime.GOOS {
		t.Fatalf("got %q on %s", name, runtime.GOOS)
	}
}

func TestCredits(t *testing.T) {
	i := Info{Wails: "v3.1.0", Go: "1.25.4", OS: "macOS 26.1", Arch: "arm64"}
	if got := i.Credits(); got != "Wails v3.1.0\nGo 1.25.4\nmacOS 26.1 (Apple silicon)" {
		t.Fatalf("got\n%s", got)
	}
	i.Wails, i.Arch = "", "amd64"
	if got := i.Credits(); got != "Go 1.25.4\nmacOS 26.1 (Intel)" {
		t.Fatalf("got\n%s", got)
	}
	if got := archName("riscv64"); got != "riscv64" {
		t.Fatalf("got %q", got)
	}
}

func TestVersions(t *testing.T) {
	for version, want := range map[string][2]string{
		"1.0.0":  {"1.0.0", ""},
		"1.2.10": {"1.2.10", ""},
		"dev":    {"", "dev"},
		"":       {"", "dev"},
	} {
		if app, build := Versions(version); app != want[0] || build != want[1] {
			t.Errorf("%q: got %q %q, want %q", version, app, build, want)
		}
	}
}
