package about

import (
	"errors"
	"os"
	"path/filepath"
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
	want := Info{Wails: "v3.1.0", Go: strings.TrimPrefix(runtime.Version(), "go"), OS: "macOS 26.1", Arch: archName(runtime.GOARCH)}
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

func TestArchName(t *testing.T) {
	for arch, want := range map[string]string{"arm64": "Apple silicon", "amd64": "Intel", "riscv64": "riscv64"} {
		if got := archName(arch); got != want {
			t.Errorf("%s: got %q, want %q", arch, got, want)
		}
	}
}

// bundle makes Matrix.app/Contents with the given Info.plist, and runs the tests as
// its executable.
func bundle(t *testing.T, plist string) {
	t.Helper()
	contents := filepath.Join(t.TempDir(), "Matrix.app", "Contents")
	if err := os.MkdirAll(filepath.Join(contents, "MacOS"), 0o755); err != nil {
		t.Fatal(err)
	}
	if plist != "" {
		if err := os.WriteFile(filepath.Join(contents, "Info.plist"), []byte(plist), 0o644); err != nil {
			t.Fatal(err)
		}
	}
	executable = func() (string, error) { return filepath.Join(contents, "MacOS", "matrix"), nil }
	t.Cleanup(func() { executable = os.Executable })
}

const plist = `<?xml version="1.0" encoding="UTF-8"?>
<plist version="1.0">
<dict>
	<key>CFBundleName</key>
	<string>Matrix</string>
	<key>CFBundleShortVersionString</key>
	<string>1.3.0</string>
</dict>
</plist>`

func TestInfoOfARelease(t *testing.T) {
	bundle(t, plist)
	got := NewService("1.4.2").Info()
	if got.Version != "1.4.2" || got.Build != "" || got.Go == "" || got.OS == "" || got.Arch == "" {
		t.Fatalf("got %+v", got)
	}
}

func TestInfoOfADevelopmentBuild(t *testing.T) {
	bundle(t, plist)
	if got := NewService("dev").Info(); got.Version != "1.3.0" || got.Build != "dev" {
		t.Fatalf("got %+v", got)
	}
}

func TestBundleVersionMissing(t *testing.T) {
	bundle(t, "")
	if got := bundleVersion(); got != "" {
		t.Errorf("no Info.plist: got %q", got)
	}
	bundle(t, "<plist><dict></dict></plist>")
	if got := bundleVersion(); got != "" {
		t.Errorf("no version in Info.plist: got %q", got)
	}
	executable = func() (string, error) { return "", errors.New("unknown") }
	if got := bundleVersion(); got != "" {
		t.Errorf("no executable: got %q", got)
	}
}
