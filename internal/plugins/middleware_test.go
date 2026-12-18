package plugins

import (
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"testing"
)

func TestMiddleware(t *testing.T) {
	s, _ := testService(t)
	files := simplePlugin("x", "1.0.0")
	files["style.css"] = "body{}"
	files["data.bin"] = "?"
	files["img/logo.webp"] = "webp"
	files[".secret"] = "hidden"
	if _, err := s.InstallFile(writePlugin(t, files)); err != nil {
		t.Fatal(err)
	}
	if err := os.Symlink("/etc/hosts", filepath.Join(s.dir, "x", "hosts.js")); err != nil {
		t.Fatal(err)
	}
	_ = os.Mkdir(filepath.Join(s.dir, "x", "sub.js"), 0o755)
	_ = os.WriteFile(filepath.Join(s.dir, "x", "locked.js"), nil, 0)

	h := Middleware(s)(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) { w.WriteHeader(http.StatusTeapot) }))
	get := func(p string) *httptest.ResponseRecorder {
		rec := httptest.NewRecorder()
		h.ServeHTTP(rec, httptest.NewRequest(http.MethodGet, p, nil))
		return rec
	}

	rec := get("/_matrix/plugins/x/index.js?v=1.0.0")
	if rec.Code != http.StatusOK || rec.Body.String() != files["index.js"] {
		t.Fatalf("index.js: %d %q", rec.Code, rec.Body.String())
	}
	if ct := rec.Header().Get("Content-Type"); ct != "text/javascript; charset=utf-8" {
		t.Errorf("Content-Type = %q", ct)
	}
	if rec.Header().Get("Cache-Control") != "no-store" || rec.Header().Get("X-Content-Type-Options") != "nosniff" {
		t.Errorf("headers = %v", rec.Header())
	}
	for p, ct := range map[string]string{
		"/_matrix/plugins/x/style.css":     "text/css; charset=utf-8",
		"/_matrix/plugins/x/data.bin":      "application/octet-stream",
		"/_matrix/plugins/x/img/logo.webp": "image/webp",
	} {
		if rec := get(p); rec.Code != http.StatusOK || rec.Header().Get("Content-Type") != ct {
			t.Errorf("%s: %d %q", p, rec.Code, rec.Header().Get("Content-Type"))
		}
	}

	for _, p := range []string{
		"/_matrix/plugins/x/../../plugins.json",
		"/_matrix/plugins/x/%2e%2e/%2e%2e/plugins.json",
		"/_matrix/plugins/x/",
		"/_matrix/plugins/x",
		"/_matrix/plugins/x/missing.js",
		"/_matrix/plugins/x/.secret",
		"/_matrix/plugins/x/hosts.js",
		"/_matrix/plugins/x/sub.js",
		"/_matrix/plugins/x/locked.js",
		"/_matrix/plugins/claude-code/index.js",
		"/_matrix/plugins/nope/index.js",
		"/_matrix/plugins/../window.json",
	} {
		if rec := get(p); rec.Code != http.StatusNotFound {
			t.Errorf("%s: %d", p, rec.Code)
		}
	}

	if rec := get("/index.html"); rec.Code != http.StatusTeapot {
		t.Errorf("other paths: %d", rec.Code)
	}

	if err := s.SetEnabled("x", false); err != nil {
		t.Fatal(err)
	}
	if rec := get("/_matrix/plugins/x/index.js"); rec.Code != http.StatusNotFound {
		t.Errorf("disabled plugin served: %d", rec.Code)
	}
}
