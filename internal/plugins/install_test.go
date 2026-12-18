package plugins

import (
	"archive/zip"
	"bytes"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"testing"
)

func TestInstallFolder(t *testing.T) {
	s, changed := testService(t)
	src := writePlugin(t, map[string]string{
		"plugin.json":   manifestJSON("lazygit", "1.0.0"),
		"index.js":      "export function activate() {}",
		"lib/util.js":   "export const x = 1",
		".git/HEAD":     "ref: main",
		"assets/a.json": "{}",
	})
	p, err := s.InstallFile(src)
	if err != nil {
		t.Fatal(err)
	}
	if p.ID != "lazygit" || !p.Enabled || p.Builtin {
		t.Errorf("installed = %+v", p)
	}
	if *changed != 1 {
		t.Errorf("windows told %d times", *changed)
	}
	dst := filepath.Join(s.dir, "lazygit")
	for _, f := range []string{"index.js", "lib/util.js", "assets/a.json"} {
		if _, err := os.Stat(filepath.Join(dst, f)); err != nil {
			t.Errorf("%s not installed: %v", f, err)
		}
	}
	if _, err := os.Stat(filepath.Join(dst, ".git")); !os.IsNotExist(err) {
		t.Error(".git was copied")
	}
	assertNoLeftovers(t, s)
}

func assertNoLeftovers(t *testing.T, s *Service) {
	t.Helper()
	entries, _ := os.ReadDir(s.dir)
	for _, e := range entries {
		if strings.HasPrefix(e.Name(), ".") {
			t.Errorf("left behind %s", e.Name())
		}
	}
}

func TestInstallZipWithTopFolder(t *testing.T) {
	s, _ := testService(t)
	zipPath := writeZip(t, map[string]string{
		"lazygit/":            "",
		"lazygit/plugin.json": manifestJSON("lazygit", "1.0.0"),
		"lazygit/index.js":    "export function activate() {}",
		"__MACOSX/._index.js": "junk",
		".DS_Store":           "junk",
	})
	if _, err := s.InstallFile(zipPath); err != nil {
		t.Fatal(err)
	}
	if _, err := os.Stat(filepath.Join(s.dir, "lazygit", "index.js")); err != nil {
		t.Fatal(err)
	}
	if _, err := os.Stat(filepath.Join(s.dir, "lazygit", "__MACOSX")); !os.IsNotExist(err) {
		t.Error("__MACOSX was unpacked")
	}
}

func TestInstallFlatZipAndReplace(t *testing.T) {
	s, _ := testService(t)
	if _, err := s.InstallFile(writeZip(t, simplePlugin("x", "1.0.0"))); err != nil {
		t.Fatal(err)
	}
	files := simplePlugin("x", "1.1.0")
	files["new.js"] = "export {}"
	c, err := s.Inspect(writeZip(t, files))
	if err != nil || c.Version != "1.1.0" || c.Installed != "1.0.0" {
		t.Fatalf("Inspect = %+v, %v", c, err)
	}
	if _, err := s.InstallFile(writeZip(t, files)); err != nil {
		t.Fatal(err)
	}
	list := s.List()
	if len(list) != 2 || list[1].Version != "1.1.0" {
		t.Fatalf("List = %+v", list)
	}
	if _, err := os.Stat(filepath.Join(s.dir, "x", "new.js")); err != nil {
		t.Error("the new version's files are missing")
	}
	assertNoLeftovers(t, s)
}

func TestInstallKeepsDisabledOnUpdate(t *testing.T) {
	s, _ := testService(t)
	if _, err := s.InstallFile(writePlugin(t, simplePlugin("x", "1.0.0"))); err != nil {
		t.Fatal(err)
	}
	if err := s.SetEnabled("x", false); err != nil {
		t.Fatal(err)
	}
	p, err := s.InstallFile(writePlugin(t, simplePlugin("x", "2.0.0")))
	if err != nil || p.Enabled {
		t.Errorf("update = %+v, %v", p, err)
	}
}

func TestInstallRejects(t *testing.T) {
	s, changed := testService(t)
	tooNew := simplePlugin("x", "1.0.0")
	tooNew["plugin.json"] = `{"id":"x","name":"X","version":"1.0.0","main":"index.js","minMatrixVersion":"9.0.0"}`
	notZip := filepath.Join(t.TempDir(), "plugin.zip")
	if err := os.WriteFile(notZip, []byte("not a zip"), 0o644); err != nil {
		t.Fatal(err)
	}
	other := filepath.Join(t.TempDir(), "plugin.tar")
	if err := os.WriteFile(other, nil, 0o644); err != nil {
		t.Fatal(err)
	}
	for name, c := range map[string]struct {
		src  string
		want string
	}{
		"missing":       {filepath.Join(t.TempDir(), "none.zip"), "no such file"},
		"not a zip":     {notZip, "not a zip"},
		"other file":    {other, "choose a plugin"},
		"zip slip":      {writeZip(t, map[string]string{"../evil.js": "x", "plugin.json": "{}"}), "not a path inside"},
		"absolute":      {writeZip(t, map[string]string{"/etc/evil": "x"}), "not a path inside"},
		"backslash":     {writeZip(t, map[string]string{`a\b.js`: "x"}), "not a path inside"},
		"no manifest":   {writeZip(t, map[string]string{"index.js": "x"}), "no plugin.json"},
		"two folders":   {writeZip(t, map[string]string{"a/plugin.json": "{}", "b/x.js": ""}), "no plugin.json"},
		"built-in id":   {writePlugin(t, simplePlugin("claude-code", "1.0.0")), "built into Matrix"},
		"needs newer":   {writePlugin(t, tooNew), "needs Matrix 9.0.0"},
		"bad manifest":  {writePlugin(t, map[string]string{"plugin.json": `{"id":"X"}`}), "lowercase"},
		"missing entry": {writePlugin(t, map[string]string{"plugin.json": manifestJSON("x", "1.0.0")}), "missing"},
	} {
		if _, err := s.InstallFile(c.src); err == nil || !strings.Contains(err.Error(), c.want) {
			t.Errorf("%s: error %v, want %q", name, err, c.want)
		}
	}
	if *changed != 0 {
		t.Errorf("windows told %d times", *changed)
	}
	if len(s.List()) != 1 {
		t.Errorf("List = %+v", s.List())
	}
	assertNoLeftovers(t, s)
}

func TestInstallRejectsLinks(t *testing.T) {
	s, _ := testService(t)
	var buf bytes.Buffer
	zw := zip.NewWriter(&buf)
	h := &zip.FileHeader{Name: "link"}
	h.SetMode(os.ModeSymlink | 0o777)
	w, _ := zw.CreateHeader(h)
	_, _ = w.Write([]byte("/etc/passwd"))
	_ = zw.Close()
	p := filepath.Join(t.TempDir(), "p.zip")
	if err := os.WriteFile(p, buf.Bytes(), 0o644); err != nil {
		t.Fatal(err)
	}
	if _, err := s.InstallFile(p); err == nil || !strings.Contains(err.Error(), "links") {
		t.Errorf("zip with a link: %v", err)
	}

	dir := writePlugin(t, simplePlugin("x", "1.0.0"))
	if err := os.Symlink("/etc/passwd", filepath.Join(dir, "link")); err != nil {
		t.Fatal(err)
	}
	if _, err := s.InstallFile(dir); err == nil || !strings.Contains(err.Error(), "links") {
		t.Errorf("folder with a link: %v", err)
	}
}

func TestInstallKeepsRunBit(t *testing.T) {
	s, _ := testService(t)
	var buf bytes.Buffer
	zw := zip.NewWriter(&buf)
	for name, body := range simplePlugin("x", "1.0.0") {
		w, _ := zw.Create(name)
		_, _ = w.Write([]byte(body))
	}
	h := &zip.FileHeader{Name: "bin/tool"}
	h.SetMode(0o755)
	w, _ := zw.CreateHeader(h)
	_, _ = w.Write([]byte("#!/bin/sh"))
	_ = zw.Close()
	p := filepath.Join(t.TempDir(), "p.zip")
	if err := os.WriteFile(p, buf.Bytes(), 0o644); err != nil {
		t.Fatal(err)
	}
	if _, err := s.InstallFile(p); err != nil {
		t.Fatal(err)
	}
	st, err := os.Stat(filepath.Join(s.dir, "x", "bin", "tool"))
	if err != nil || st.Mode().Perm() != 0o755 {
		t.Errorf("tool mode = %v, %v", st.Mode(), err)
	}
}

func TestInstallLimits(t *testing.T) {
	s, _ := testService(t)
	many := simplePlugin("x", "1.0.0")
	for i := range maxFiles {
		many["f/"+strconv.Itoa(i)+".js"] = ""
	}
	if _, err := s.InstallFile(writeZip(t, many)); err == nil || !strings.Contains(err.Error(), "too large") {
		t.Errorf("too many files: %v", err)
	}
	if _, err := s.InstallFile(writePlugin(t, many)); err == nil || !strings.Contains(err.Error(), "too large") {
		t.Errorf("too many files in a folder: %v", err)
	}

	var b budget
	b.size = maxTotalSize - 1
	if err := b.copyLimited(filepath.Join(t.TempDir(), "f"), strings.NewReader("ab"), 0o644); err != errTooLarge {
		t.Errorf("too large: %v", err)
	}
}

func TestInstallWithoutFolder(t *testing.T) {
	s := newService("1.7.0", nil, "")
	if _, err := s.InstallFile(writePlugin(t, simplePlugin("x", "1.0.0"))); err == nil {
		t.Error("installed without a folder")
	}
	if _, ok := s.enabledDir("x"); ok {
		t.Error("enabledDir without a folder")
	}
	if err := s.SetEnabled("x", false); err == nil {
		t.Error("SetEnabled of an unknown plugin")
	}
}

func TestEntryPath(t *testing.T) {
	for in, want := range map[string]string{"a/b.js": "a/b.js", "a/../b.js": "b.js", "./": "", "a/": "a"} {
		if got, err := entryPath(in); err != nil || got != want {
			t.Errorf("entryPath(%q) = %q, %v", in, got, err)
		}
	}
	for _, in := range []string{"..", "../x", "a/../../x", "/x", `a\x`} {
		if _, err := entryPath(in); err == nil {
			t.Errorf("entryPath(%q): no error", in)
		}
	}
}

func TestCommitFailureRestoresOld(t *testing.T) {
	s, _ := testService(t)
	if _, err := s.InstallFile(writePlugin(t, simplePlugin("x", "1.0.0"))); err != nil {
		t.Fatal(err)
	}
	st, err := s.stage(writePlugin(t, simplePlugin("x", "2.0.0")))
	if err != nil {
		t.Fatal(err)
	}
	// The staged folder is gone, so moving it into place fails.
	st.root = filepath.Join(st.tmp, "gone")
	if err := s.commit(st); err == nil {
		t.Fatal("commit of a missing folder succeeded")
	}
	if m, err := readManifest(filepath.Join(s.dir, "x")); err != nil || m.Version != "1.0.0" {
		t.Errorf("old version not restored: %+v, %v", m, err)
	}
}
