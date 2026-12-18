package plugins

import (
	"mime"
	"net/http"
	"os"
	"path"
	"path/filepath"
	"strings"

	"github.com/wailsapp/wails/v3/pkg/application"
)

// AssetPath is where windows load an installed plugin's files from:
// AssetPath<id>/<file>, e.g. /_matrix/plugins/lazygit/index.js.
const AssetPath = "/_matrix/plugins/"

// contentTypes are what plugin files are served as, by extension, where Go's own table
// might differ from one Mac to another. Others go by mime.TypeByExtension.
var contentTypes = map[string]string{
	".js":   "text/javascript; charset=utf-8",
	".mjs":  "text/javascript; charset=utf-8",
	".css":  "text/css; charset=utf-8",
	".json": "application/json",
	".svg":  "image/svg+xml",
	".png":  "image/png",
	".html": "text/html; charset=utf-8",
}

// Middleware serves the files of installed plugins that are enabled at AssetPath, so a
// window can import a plugin's module. It serves nothing of a disabled plugin and nothing
// outside a plugin's folder. (Not a method, or it would be bound for the frontend too.)
func Middleware(s *Service) application.Middleware {
	return func(next http.Handler) http.Handler {
		return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			if !strings.HasPrefix(r.URL.Path, AssetPath) {
				next.ServeHTTP(w, r)
				return
			}
			s.serveAsset(w, r)
		})
	}
}

func (s *Service) serveAsset(w http.ResponseWriter, r *http.Request) {
	rest := strings.TrimPrefix(r.URL.Path, AssetPath)
	id, file, _ := strings.Cut(rest, "/")
	dir, ok := s.enabledDir(id)
	// Cleaning a rooted path drops any "..", so the file stays inside dir.
	file = strings.TrimPrefix(path.Clean("/"+file), "/")
	if !ok || file == "" || strings.HasPrefix(path.Base(file), ".") {
		http.NotFound(w, r)
		return
	}
	p := filepath.Join(dir, filepath.FromSlash(file))
	st, err := os.Lstat(p)
	if err != nil || !st.Mode().IsRegular() {
		http.NotFound(w, r)
		return
	}
	f, err := os.Open(p)
	if err != nil {
		http.NotFound(w, r)
		return
	}
	defer f.Close()
	ext := strings.ToLower(path.Ext(file))
	ct := contentTypes[ext]
	if ct == "" {
		ct = mime.TypeByExtension(ext)
	}
	if ct == "" {
		ct = "application/octet-stream"
	}
	w.Header().Set("Content-Type", ct)
	w.Header().Set("X-Content-Type-Options", "nosniff")
	// A reinstalled plugin is loaded with another URL, but its other files keep theirs.
	w.Header().Set("Cache-Control", "no-store")
	http.ServeContent(w, r, file, st.ModTime(), f)
}
