package update

import (
	"context"
	"errors"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"time"
)

// teamID is the Apple Developer team whose Developer ID signs Matrix releases.
const teamID = "HK5UUPTYBS"

// codeRequirement is what a downloaded update must be signed to: Matrix, signed with a
// Developer ID Application certificate of teamID, which Apple issued. It is the
// designated requirement release builds carry.
const codeRequirement = `identifier "` + bundleID + `" and anchor apple generic` +
	` and certificate 1[field.1.2.840.113635.100.6.2.6] /* exists */` +
	` and certificate leaf[field.1.2.840.113635.100.6.1.13] /* exists */` +
	` and certificate leaf[subject.OU] = "` + teamID + `"`

// codesignPath is the tool that checks code signatures; tests point it elsewhere.
var codesignPath = "/usr/bin/codesign"

// codesignTimeout bounds the check, which reads every file of the bundle.
const codesignTimeout = 2 * time.Minute

// checkCodeSignature reports whether the app bundle at path is intact and signed by
// Matrix's developer. Anything short of codesign saying so is an error: an update that
// can't be checked isn't installed.
//
// The Wails updater checks the signature too, but only after it has swapped the update
// in, and only that it is intact, not who signed it.
func checkCodeSignature(ctx context.Context, path string) error {
	ctx, cancel := context.WithTimeout(ctx, codesignTimeout)
	defer cancel()
	out, err := exec.CommandContext(ctx, codesignPath, "--verify", "--deep", "--strict", "-R="+codeRequirement, path).CombinedOutput()
	if err == nil {
		return nil
	}
	if msg := strings.TrimSpace(string(out)); msg != "" {
		// codesign prints the bundle's path first; the reason comes after it.
		lines := strings.Split(msg, "\n")
		return fmt.Errorf("app signature check failed: %s", strings.TrimPrefix(lines[0], path+": "))
	}
	return fmt.Errorf("app signature check failed: %w", err)
}

// removeDownload deletes a downloaded update: the "wails-update-*" folder the updater
// unpacked it into, or the bundle itself if it isn't in one.
func removeDownload(path string) error {
	dir := path
	for p := filepath.Dir(path); p != filepath.Dir(p); p = filepath.Dir(p) {
		if strings.HasPrefix(filepath.Base(p), "wails-update-") {
			dir = p
			break
		}
	}
	return os.RemoveAll(dir)
}

// errNoDownload is returned when the updater reports an update staged, but not where.
var errNoDownload = errors.New("the downloaded update is missing")
