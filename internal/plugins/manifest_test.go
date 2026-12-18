package plugins

import (
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func TestManifestValidate(t *testing.T) {
	good := Manifest{ID: "lazy-git2", Name: "Lazygit", Version: "1.2.3", Main: "dist/index.mjs", MinMatrixVersion: "1.7.0"}
	if err := good.validate(); err != nil {
		t.Fatalf("valid manifest: %v", err)
	}
	for name, change := range map[string]func(*Manifest){
		"uppercase id":      func(m *Manifest) { m.ID = "Lazy" },
		"empty id":          func(m *Manifest) { m.ID = "" },
		"leading dash":      func(m *Manifest) { m.ID = "-x" },
		"long id":           func(m *Manifest) { m.ID = strings.Repeat("a", 65) },
		"no name":           func(m *Manifest) { m.Name = "  " },
		"bad version":       func(m *Manifest) { m.Version = "1.2" },
		"bad min version":   func(m *Manifest) { m.MinMatrixVersion = "latest" },
		"no main":           func(m *Manifest) { m.Main = "" },
		"main outside":      func(m *Manifest) { m.Main = "../index.js" },
		"main absolute":     func(m *Manifest) { m.Main = "/index.js" },
		"main not clean":    func(m *Manifest) { m.Main = "./index.js" },
		"main backslash":    func(m *Manifest) { m.Main = `dist\index.js` },
		"main not a module": func(m *Manifest) { m.Main = "index.ts" },
		"main is parent":    func(m *Manifest) { m.Main = ".." },
	} {
		m := good
		change(&m)
		if m.validate() == nil {
			t.Errorf("%s: no error", name)
		}
	}
}

func TestReadManifest(t *testing.T) {
	dir := writePlugin(t, simplePlugin("x", "1.0.0"))
	m, err := readManifest(dir)
	if err != nil || m.ID != "x" || m.Main != "index.js" {
		t.Fatalf("readManifest = %+v, %v", m, err)
	}

	if _, err := readManifest(t.TempDir()); err == nil || !strings.Contains(err.Error(), "no plugin.json") {
		t.Errorf("missing manifest: %v", err)
	}
	if _, err := readManifest(writePlugin(t, map[string]string{"plugin.json": "{"})); err == nil {
		t.Error("broken JSON: no error")
	}
	if _, err := readManifest(writePlugin(t, map[string]string{"plugin.json": `{"id":"x"}`})); err == nil {
		t.Error("invalid manifest: no error")
	}
	if _, err := readManifest(writePlugin(t, map[string]string{"plugin.json": manifestJSON("x", "1.0.0")})); err == nil || !strings.Contains(err.Error(), "missing") {
		t.Errorf("missing module: %v", err)
	}
	big := writePlugin(t, map[string]string{"plugin.json": `{"description":"` + strings.Repeat("a", maxManifest) + `"}`})
	if _, err := readManifest(big); err == nil || !strings.Contains(err.Error(), "too large") {
		t.Errorf("large manifest: %v", err)
	}
	// A folder named plugin.json can't be read.
	odd := t.TempDir()
	if err := os.Mkdir(filepath.Join(odd, ManifestFile), 0o755); err != nil {
		t.Fatal(err)
	}
	if _, err := readManifest(odd); err == nil {
		t.Error("manifest folder: no error")
	}
	// Nor can one that isn't readable.
	locked := writePlugin(t, simplePlugin("x", "1.0.0"))
	if err := os.Chmod(filepath.Join(locked, ManifestFile), 0); err != nil {
		t.Fatal(err)
	}
	if _, err := readManifest(locked); err == nil {
		t.Error("unreadable manifest: no error")
	}
}

func TestCompareVersions(t *testing.T) {
	for _, c := range []struct {
		a, b string
		want int
	}{
		{"1.2.3", "1.2.3", 0},
		{"1.2.3", "1.10.0", -1},
		{"2.0.0", "1.99.99", 1},
		{"1.0.0-beta", "1.0.0", 0},
		{"dev", "1.0.0", -1},
		{"1.0.0", "dev", 1},
		{"dev", "x", 0},
		{"1.2.4", "1.2.3", 1},
	} {
		if got := compareVersions(c.a, c.b); got != c.want {
			t.Errorf("compareVersions(%q, %q) = %d, want %d", c.a, c.b, got, c.want)
		}
	}
}

func TestCheckSupported(t *testing.T) {
	m := Manifest{Name: "P", MinMatrixVersion: "1.8.0"}
	if err := checkSupported(m, "1.7.0"); err == nil || !strings.Contains(err.Error(), "needs Matrix 1.8.0") {
		t.Errorf("older app: %v", err)
	}
	for _, app := range []string{"1.8.0", "2.0.0", "dev"} {
		if err := checkSupported(m, app); err != nil {
			t.Errorf("app %s: %v", app, err)
		}
	}
	if err := checkSupported(Manifest{}, "0.1.0"); err != nil {
		t.Errorf("no minimum: %v", err)
	}
}
