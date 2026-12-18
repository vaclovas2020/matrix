package plugins

import (
	"archive/zip"
	"bytes"
	"encoding/json"
	"os"
	"path/filepath"
	"testing"
)

var claude = Manifest{ID: "claude-code", Name: "Claude Code", Author: "Matrix"}

// testService keeps its plugins in a temporary folder and counts what it tells the windows.
func testService(t *testing.T) (*Service, *int) {
	t.Helper()
	s := newService("1.7.0", []Manifest{claude}, t.TempDir())
	n := 0
	s.changed = func() { n++ }
	return s, &n
}

func manifestJSON(id, version string) string {
	b, _ := json.Marshal(Manifest{ID: id, Name: "Plugin " + id, Version: version, Main: "index.js"})
	return string(b)
}

// writePlugin makes a plugin folder with the given files.
func writePlugin(t *testing.T, files map[string]string) string {
	t.Helper()
	dir := t.TempDir()
	for name, body := range files {
		p := filepath.Join(dir, filepath.FromSlash(name))
		if err := os.MkdirAll(filepath.Dir(p), 0o755); err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(p, []byte(body), 0o644); err != nil {
			t.Fatal(err)
		}
	}
	return dir
}

func simplePlugin(id, version string) map[string]string {
	return map[string]string{"plugin.json": manifestJSON(id, version), "index.js": "export function activate() {}"}
}

// zipBytes zips the given files; a name ending in "/" is a folder.
func zipBytes(t *testing.T, files map[string]string) []byte {
	t.Helper()
	var buf bytes.Buffer
	zw := zip.NewWriter(&buf)
	for name, body := range files {
		w, err := zw.Create(name)
		if err != nil {
			t.Fatal(err)
		}
		if _, err := w.Write([]byte(body)); err != nil {
			t.Fatal(err)
		}
	}
	if err := zw.Close(); err != nil {
		t.Fatal(err)
	}
	return buf.Bytes()
}

func writeZip(t *testing.T, files map[string]string) string {
	t.Helper()
	p := filepath.Join(t.TempDir(), "plugin.zip")
	if err := os.WriteFile(p, zipBytes(t, files), 0o644); err != nil {
		t.Fatal(err)
	}
	return p
}
