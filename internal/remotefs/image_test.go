package remotefs

import (
	"io"
	"net/http"
	"net/http/httptest"
	"net/url"
	"os"
	"path/filepath"
	"strconv"
	"testing"
)

// pngBytes is the start of a PNG; the server doesn't look inside.
var pngBytes = []byte("\x89PNG\r\n\x1a\n\x00\x00\x00\rIHDR")

func TestReadFileOfAnImage(t *testing.T) {
	p := filepath.Join(t.TempDir(), "Logo.PNG")
	must(t, os.WriteFile(p, pngBytes, 0o644))
	fc, err := readFile(localBackend{}, p)
	if err != nil || !fc.Image || fc.Binary || fc.Content != "" || fc.Size != int64(len(pngBytes)) {
		t.Fatalf("got %+v %v", fc, err)
	}
}

func TestImageType(t *testing.T) {
	for p, want := range map[string]string{
		"/a/b.png": "image/png", "/a/b.JPG": "image/jpeg", "/a/b.jpeg": "image/jpeg", "/a/b.webp": "image/webp",
		"/a/b.svg": "", "/a/b.txt": "", "/a/png": "",
	} {
		if got := imageType(p); got != want {
			t.Errorf("%s: got %q, want %q", p, got, want)
		}
	}
}

// get asks the middleware for path over conn, with other requests going to a handler
// that answers "page".
func get(t *testing.T, s *Service, method, conn, p string) *http.Response {
	t.Helper()
	next := http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) { _, _ = io.WriteString(w, "page") })
	target := ImagePath + "?" + url.Values{"conn": {conn}, "path": {p}}.Encode()
	rec := httptest.NewRecorder()
	ImageMiddleware(s)(next).ServeHTTP(rec, httptest.NewRequest(method, target, nil))
	return rec.Result()
}

func body(t *testing.T, res *http.Response) string {
	t.Helper()
	b, err := io.ReadAll(res.Body)
	if err != nil {
		t.Fatal(err)
	}
	return string(b)
}

func TestImageMiddleware(t *testing.T) {
	dir := t.TempDir()
	img := filepath.Join(dir, "shot.png")
	must(t, os.WriteFile(img, pngBytes, 0o644))
	must(t, os.WriteFile(filepath.Join(dir, "secret.txt"), []byte("key"), 0o600))
	must(t, os.Mkdir(filepath.Join(dir, "folder.png"), 0o755))
	s := NewService(nil)

	res := get(t, s, http.MethodGet, LocalID, img)
	if res.StatusCode != http.StatusOK || body(t, res) != string(pngBytes) {
		t.Fatalf("image: %d", res.StatusCode)
	}
	if res.Header.Get("Content-Type") != "image/png" || res.Header.Get("Content-Length") != strconv.Itoa(len(pngBytes)) || res.Header.Get("Cache-Control") != "no-store" {
		t.Errorf("headers: %v", res.Header)
	}
	if res := get(t, s, http.MethodHead, LocalID, img); res.StatusCode != http.StatusOK || body(t, res) != "" {
		t.Errorf("head: %d", res.StatusCode)
	}

	for name, tc := range map[string]struct {
		conn, path string
		status     int
	}{
		"not an image":  {LocalID, filepath.Join(dir, "secret.txt"), http.StatusNotFound},
		"relative path": {LocalID, "shot.png", http.StatusNotFound},
		"missing":       {LocalID, filepath.Join(dir, "gone.png"), http.StatusNotFound},
		"a folder":      {LocalID, filepath.Join(dir, "folder.png"), http.StatusNotFound},
	} {
		if res := get(t, s, http.MethodGet, tc.conn, tc.path); res.StatusCode != tc.status {
			t.Errorf("%s: got %d, want %d", name, res.StatusCode, tc.status)
		}
	}

	// Everything else is the app's own pages.
	rec := httptest.NewRecorder()
	next := http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) { _, _ = io.WriteString(w, "page") })
	ImageMiddleware(s)(next).ServeHTTP(rec, httptest.NewRequest(http.MethodGet, "/index.html", nil))
	if rec.Body.String() != "page" {
		t.Errorf("page: %q", rec.Body.String())
	}
}

func TestImageMiddlewareOverSSH(t *testing.T) {
	s, id := connect(t)
	img := filepath.Join(t.TempDir(), "shot.png")
	must(t, os.WriteFile(img, pngBytes, 0o644))
	if res := get(t, s, http.MethodGet, id, img); res.StatusCode != http.StatusOK || body(t, res) != string(pngBytes) {
		t.Fatalf("got %d", res.StatusCode)
	}
	if res := get(t, s, http.MethodGet, "gone", img); res.StatusCode != http.StatusServiceUnavailable {
		t.Errorf("closed connection: %d", res.StatusCode)
	}
}

// unopenable images can be found but not opened.
type unopenable struct{ localBackend }

func (unopenable) OpenFile(string, int) (io.ReadWriteCloser, error) { return nil, os.ErrPermission }

func TestServeImageThatCantBeOpened(t *testing.T) {
	img := filepath.Join(t.TempDir(), "shot.png")
	must(t, os.WriteFile(img, pngBytes, 0o644))
	rec := httptest.NewRecorder()
	serveImage(unopenable{}, rec, img)
	if rec.Code != http.StatusNotFound {
		t.Errorf("got %d", rec.Code)
	}
}
