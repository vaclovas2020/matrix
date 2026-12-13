package remotefs

import (
	"io"
	"net/http"
	"os"
	"path"
	"strconv"
	"strings"

	"github.com/wailsapp/wails/v3/pkg/application"
)

// ImagePath is where the app's pages load images from: ImagePath?conn=<connection
// ID>&path=<file>.
const ImagePath = "/_matrix/image"

// imageTypes are the images the app shows, by extension, with their content types. SVG
// is left out: it's text, and opens in the editor.
var imageTypes = map[string]string{
	".png":  "image/png",
	".jpg":  "image/jpeg",
	".jpeg": "image/jpeg",
	".gif":  "image/gif",
	".webp": "image/webp",
	".bmp":  "image/bmp",
	".ico":  "image/x-icon",
	".avif": "image/avif",
}

// imageType is the content type of an image the app shows, or "" for other files.
func imageType(p string) string {
	return imageTypes[strings.ToLower(path.Ext(p))]
}

// ImageMiddleware serves images to the app's pages at ImagePath, from this Mac or a
// remote host, using the connections of s, so that an <img> can show them without their
// bytes passing through a bound call. It serves nothing but images. (Not a method, or it
// would be bound for the frontend too.)
func ImageMiddleware(s *Service) application.Middleware {
	return func(next http.Handler) http.Handler {
		return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			if r.URL.Path != ImagePath {
				next.ServeHTTP(w, r)
				return
			}
			s.serveImage(w, r)
		})
	}
}

func (s *Service) serveImage(w http.ResponseWriter, r *http.Request) {
	p := r.URL.Query().Get("path")
	if imageType(p) == "" || !path.IsAbs(p) {
		http.Error(w, "not an image", http.StatusNotFound)
		return
	}
	c, err := s.client(r.URL.Query().Get("conn"))
	if err != nil {
		http.Error(w, err.Error(), http.StatusServiceUnavailable)
		return
	}
	if r.Method == http.MethodHead {
		w = headOnly{w}
	}
	serveImage(c, w, p)
}

// serveImage sends the image at p, which imageType knows.
func serveImage(c backend, w http.ResponseWriter, p string) {
	st, err := c.Stat(p)
	if err != nil || !st.Mode().IsRegular() {
		http.Error(w, "no such image", http.StatusNotFound)
		return
	}
	f, err := c.OpenFile(p, os.O_RDONLY)
	if err != nil {
		http.Error(w, err.Error(), http.StatusNotFound)
		return
	}
	defer f.Close()
	w.Header().Set("Content-Type", imageType(p))
	w.Header().Set("Content-Length", strconv.FormatInt(st.Size(), 10))
	// The page asks again with another URL when the file changes.
	w.Header().Set("Cache-Control", "no-store")
	_, _ = io.Copy(w, f)
}

// headOnly answers a HEAD request: it leaves out the body.
type headOnly struct{ http.ResponseWriter }

func (headOnly) Write(b []byte) (int, error) { return len(b), nil }
