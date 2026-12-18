// Package plugins keeps the plugins of Matrix: those built into the app and those the user
// installed, from a file or from the marketplace, and which of them are enabled. A plugin
// the user installs is a folder with a plugin.json and an ES module, which every window
// loads from Middleware and hands the frontend's plugin API.
package plugins

import (
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"os"
	"path"
	"path/filepath"
	"regexp"
	"strconv"
	"strings"
)

// ManifestFile is the name of a plugin's manifest, at the top of its folder.
const ManifestFile = "plugin.json"

// maxManifest is the most a manifest may hold; any real one is far smaller.
const maxManifest = 64 << 10

// Manifest describes a plugin: what plugin.json says, or for a built-in plugin, what the
// app says about it.
type Manifest struct {
	ID          string `json:"id"`
	Name        string `json:"name"`
	Version     string `json:"version"`
	Description string `json:"description"`
	Author      string `json:"author"`
	// Main is the ES module the windows load, relative to the plugin's folder. Built-in
	// plugins have none: they are part of the frontend.
	Main string `json:"main"`
	// MinMatrixVersion is the oldest release of Matrix the plugin works with, if any.
	MinMatrixVersion string `json:"minMatrixVersion"`
}

var (
	idPattern      = regexp.MustCompile(`^[a-z0-9][a-z0-9-]{0,63}$`)
	versionPattern = regexp.MustCompile(`^(\d+)\.(\d+)\.(\d+)(?:[-+][0-9A-Za-z.+-]*)?$`)
)

// validID reports whether id may name a plugin, and so a folder under the plugins folder.
func validID(id string) bool { return idPattern.MatchString(id) }

// validate checks what an installed plugin's manifest must have.
func (m Manifest) validate() error {
	switch {
	case !validID(m.ID):
		return fmt.Errorf("plugin id %q must be lowercase letters, digits and dashes", m.ID)
	case strings.TrimSpace(m.Name) == "":
		return errors.New("the plugin has no name")
	case !versionPattern.MatchString(m.Version):
		return fmt.Errorf("plugin version %q is not like 1.2.3", m.Version)
	case m.MinMatrixVersion != "" && !versionPattern.MatchString(m.MinMatrixVersion):
		return fmt.Errorf("minMatrixVersion %q is not like 1.2.3", m.MinMatrixVersion)
	case !validMain(m.Main):
		return fmt.Errorf("main %q must be a .js or .mjs file inside the plugin", m.Main)
	}
	return nil
}

// validMain reports whether main names a module inside the plugin's folder.
func validMain(main string) bool {
	if main == "" || strings.Contains(main, `\`) || path.IsAbs(main) || path.Clean(main) != main {
		return false
	}
	if main == ".." || strings.HasPrefix(main, "../") {
		return false
	}
	ext := path.Ext(main)
	return ext == ".js" || ext == ".mjs"
}

// readManifest reads and checks the manifest of the plugin in dir, and that its module is
// there.
func readManifest(dir string) (Manifest, error) {
	f, err := os.Open(filepath.Join(dir, ManifestFile))
	if err != nil {
		if errors.Is(err, os.ErrNotExist) {
			return Manifest{}, fmt.Errorf("no %s at the top of the plugin", ManifestFile)
		}
		return Manifest{}, err
	}
	defer f.Close()
	b, err := io.ReadAll(io.LimitReader(f, maxManifest+1))
	if err != nil {
		return Manifest{}, err
	}
	if len(b) > maxManifest {
		return Manifest{}, fmt.Errorf("%s is too large", ManifestFile)
	}
	var m Manifest
	if err := json.Unmarshal(b, &m); err != nil {
		return Manifest{}, fmt.Errorf("%s: %w", ManifestFile, err)
	}
	if err := m.validate(); err != nil {
		return m, err
	}
	st, err := os.Lstat(filepath.Join(dir, filepath.FromSlash(m.Main)))
	if err != nil || !st.Mode().IsRegular() {
		return m, fmt.Errorf("the plugin's main module %s is missing", m.Main)
	}
	return m, nil
}

// parseVersion splits "1.2.3" (with any pre-release or build suffix) into its numbers.
func parseVersion(v string) ([3]int, bool) {
	var n [3]int
	m := versionPattern.FindStringSubmatch(v)
	if m == nil {
		return n, false
	}
	for i := range n {
		n[i], _ = strconv.Atoi(m[i+1])
	}
	return n, true
}

// compareVersions is -1, 0 or 1 as a is older than, the same as or newer than b. A version
// that isn't like 1.2.3 counts as older than any that is.
func compareVersions(a, b string) int {
	va, okA := parseVersion(a)
	vb, okB := parseVersion(b)
	switch {
	case !okA && !okB:
		return 0
	case !okA:
		return -1
	case !okB:
		return 1
	}
	for i := range va {
		if va[i] != vb[i] {
			if va[i] < vb[i] {
				return -1
			}
			return 1
		}
	}
	return 0
}

// checkSupported fails when the plugin needs a newer Matrix than app. Development builds,
// whose version isn't a release's, run every plugin.
func checkSupported(m Manifest, app string) error {
	if m.MinMatrixVersion == "" {
		return nil
	}
	if _, release := parseVersion(app); !release {
		return nil
	}
	if compareVersions(app, m.MinMatrixVersion) < 0 {
		return fmt.Errorf("%s needs Matrix %s or later; this is %s", m.Name, m.MinMatrixVersion, app)
	}
	return nil
}
