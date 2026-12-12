package update

import (
	"context"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"strconv"
	"strings"
	"testing"
)

// fakeCodesign stands in for codesign until the test ends: it records its arguments in
// the returned file, prints output and exits with status.
func fakeCodesign(t *testing.T, status int, output string) (argsFile string) {
	t.Helper()
	dir := t.TempDir()
	argsFile = filepath.Join(dir, "args")
	script := filepath.Join(dir, "codesign")
	body := "#!/bin/sh\nprintf '%s\\n' \"$@\" >> " + argsFile + "\nprintf '%s' '" + output + "' >&2\nexit " + strconv.Itoa(status) + "\n"
	if err := os.WriteFile(script, []byte(body), 0o755); err != nil {
		t.Fatal(err)
	}
	old := codesignPath
	codesignPath = script
	t.Cleanup(func() { codesignPath = old })
	return argsFile
}

func TestCheckCodeSignatureAsksForMatrixDeveloperID(t *testing.T) {
	args := fakeCodesign(t, 0, "")
	if err := checkCodeSignature(context.Background(), "/x/matrix.app"); err != nil {
		t.Fatal(err)
	}
	got, _ := os.ReadFile(args)
	want := "--verify\n--deep\n--strict\n-R=" + codeRequirement + "\n/x/matrix.app\n"
	if string(got) != want {
		t.Fatalf("codesign got\n%s\nwant\n%s", got, want)
	}
	for _, part := range []string{`identifier "com.vaclovas2020.matrix"`, "anchor apple generic", `leaf[subject.OU] = "HK5UUPTYBS"`} {
		if !strings.Contains(codeRequirement, part) {
			t.Errorf("requirement lacks %s", part)
		}
	}
}

func TestCheckCodeSignatureFailures(t *testing.T) {
	fakeCodesign(t, 3, "/x/matrix.app: a sealed resource is missing or invalid\nfile missing: /x/matrix.app/y")
	err := checkCodeSignature(context.Background(), "/x/matrix.app")
	if err == nil || err.Error() != "app signature check failed: a sealed resource is missing or invalid" {
		t.Fatalf("got %v", err)
	}
	fakeCodesign(t, 1, "")
	if err := checkCodeSignature(context.Background(), "/x/matrix.app"); err == nil || !strings.Contains(err.Error(), "exit status 1") {
		t.Fatalf("got %v", err)
	}
	codesignPath = filepath.Join(t.TempDir(), "missing")
	if err := checkCodeSignature(context.Background(), "/x/matrix.app"); err == nil {
		t.Fatal("passed without codesign")
	}
}

// On a Mac, the real codesign refuses an app that is signed, but not by Matrix's developer.
func TestCheckCodeSignatureRefusesAdHocSignedApp(t *testing.T) {
	if runtime.GOOS != "darwin" {
		t.Skip("needs macOS codesign")
	}
	app := filepath.Join(t.TempDir(), "matrix.app")
	exe := filepath.Join(app, "Contents", "MacOS", "matrix")
	must := func(err error) {
		t.Helper()
		if err != nil {
			t.Fatal(err)
		}
	}
	must(os.MkdirAll(filepath.Dir(exe), 0o755))
	plist := `<?xml version="1.0" encoding="UTF-8"?><plist version="1.0"><dict><key>CFBundleIdentifier</key><string>` + bundleID + `</string><key>CFBundleExecutable</key><string>matrix</string></dict></plist>`
	must(os.WriteFile(filepath.Join(app, "Contents", "Info.plist"), []byte(plist), 0o644))
	bin, err := os.ReadFile("/usr/bin/true")
	must(err)
	must(os.WriteFile(exe, bin, 0o755))
	if out, err := exec.Command(codesignPath, "--force", "-s", "-", app).CombinedOutput(); err != nil {
		t.Fatalf("ad-hoc signing: %v %s", err, out)
	}
	// Intact, so only who signed it fails.
	if out, err := exec.Command(codesignPath, "--verify", "--deep", "--strict", app).CombinedOutput(); err != nil {
		t.Fatalf("ad-hoc app doesn't verify: %v %s", err, out)
	}
	err = checkCodeSignature(context.Background(), app)
	if err == nil || !strings.Contains(err.Error(), "requirement") {
		t.Fatalf("got %v, want a failed requirement", err)
	}
}

func TestRemoveDownload(t *testing.T) {
	dir := t.TempDir()
	staged := filepath.Join(dir, "wails-update-123", "x", "matrix.app")
	if err := os.MkdirAll(staged, 0o755); err != nil {
		t.Fatal(err)
	}
	if err := removeDownload(staged); err != nil {
		t.Fatal(err)
	}
	if _, err := os.Stat(filepath.Join(dir, "wails-update-123")); !os.IsNotExist(err) {
		t.Fatalf("staging folder left: %v", err)
	}
	// Not in a staging folder: only the bundle goes.
	loose := filepath.Join(dir, "other", "matrix.app")
	if err := os.MkdirAll(loose, 0o755); err != nil {
		t.Fatal(err)
	}
	if err := removeDownload(loose); err != nil {
		t.Fatal(err)
	}
	if _, err := os.Stat(loose); !os.IsNotExist(err) {
		t.Fatal("bundle left")
	}
	if _, err := os.Stat(filepath.Join(dir, "other")); err != nil {
		t.Fatal("removed more than the bundle")
	}
}

func TestCheckDownloadWithoutAPath(t *testing.T) {
	if err := checkDownload(context.Background(), ""); err != errNoDownload {
		t.Fatalf("got %v", err)
	}
}
