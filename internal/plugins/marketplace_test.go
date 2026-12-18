package plugins

import (
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

// market serves a catalogue and the zips it lists, over HTTPS.
type market struct {
	srv      *httptest.Server
	listings []Listing
	zips     map[string][]byte
	status   int
}

func newMarket(t *testing.T, s *Service) *market {
	t.Helper()
	m := &market{zips: map[string][]byte{}, status: http.StatusOK}
	m.srv = httptest.NewTLSServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if m.status != http.StatusOK {
			w.WriteHeader(m.status)
			return
		}
		if r.URL.Path == cataloguePath {
			_ = json.NewEncoder(w).Encode(map[string]any{"plugins": m.listings})
			return
		}
		b, ok := m.zips[r.URL.Path]
		if !ok {
			http.NotFound(w, r)
			return
		}
		_, _ = w.Write(b)
	}))
	t.Cleanup(m.srv.Close)
	s.marketplace = m.srv.URL
	s.client = m.srv.Client()
	return m
}

// offer lists a plugin whose zip holds files, at a relative download link.
func (m *market) offer(t *testing.T, id, version string, files map[string]string) {
	b := zipBytes(t, files)
	sum := sha256.Sum256(b)
	p := "/files/" + id + "-" + version + ".zip"
	m.zips[p] = b
	m.listings = append(m.listings, Listing{ID: id, Name: "Plugin " + id, Version: version, Download: "files/" + id + "-" + version + ".zip", SHA256: hex.EncodeToString(sum[:])})
}

func TestCatalogue(t *testing.T) {
	s, _ := testService(t)
	m := newMarket(t, s)
	m.offer(t, "a", "1.0.0", simplePlugin("a", "1.0.0"))
	m.offer(t, "b", "2.0.0", simplePlugin("b", "2.0.0"))
	// Left out: invalid entries and a built-in's id.
	m.listings = append(m.listings,
		Listing{ID: "Bad", Name: "x", Version: "1.0.0", Download: "x"},
		Listing{ID: "c", Name: "x", Version: "one", Download: "x"},
		Listing{ID: "d", Name: "", Version: "1.0.0", Download: "x"},
		Listing{ID: "e", Name: "x", Version: "1.0.0"},
		Listing{ID: "claude-code", Name: "x", Version: "1.0.0", Download: "x"},
	)
	if _, err := s.InstallFile(writePlugin(t, simplePlugin("b", "1.0.0"))); err != nil {
		t.Fatal(err)
	}
	list, err := s.Catalogue()
	if err != nil {
		t.Fatal(err)
	}
	if len(list) != 2 || list[0].ID != "a" || list[0].Installed != "" || list[1].Installed != "1.0.0" {
		t.Errorf("Catalogue = %+v", list)
	}
}

func TestCatalogueUnavailable(t *testing.T) {
	s, _ := testService(t)
	m := newMarket(t, s)
	m.status = http.StatusServiceUnavailable
	if _, err := s.Catalogue(); err == nil || !strings.Contains(err.Error(), "503") {
		t.Errorf("unavailable: %v", err)
	}
	m.srv.Close()
	if _, err := s.Catalogue(); err == nil || !strings.Contains(err.Error(), "can't be reached") {
		t.Errorf("down: %v", err)
	}
}

func TestCatalogueGarbage(t *testing.T) {
	s, _ := testService(t)
	srv := httptest.NewTLSServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) { _, _ = w.Write([]byte("<html>")) }))
	defer srv.Close()
	s.marketplace, s.client = srv.URL, srv.Client()
	if _, err := s.Catalogue(); err == nil || !strings.Contains(err.Error(), "can't be read") {
		t.Errorf("garbage: %v", err)
	}
}

func TestInstallFromMarketplace(t *testing.T) {
	s, changed := testService(t)
	m := newMarket(t, s)
	m.offer(t, "a", "1.0.0", simplePlugin("a", "1.0.0"))
	p, err := s.InstallFromMarketplace("a")
	if err != nil {
		t.Fatal(err)
	}
	if p.ID != "a" || p.Version != "1.0.0" || *changed != 1 {
		t.Errorf("installed %+v, told %d", p, *changed)
	}
	if _, err := os.Stat(filepath.Join(s.dir, "a", "index.js")); err != nil {
		t.Error(err)
	}
	assertNoLeftovers(t, s)
}

func TestInstallFromMarketplaceRejects(t *testing.T) {
	s, changed := testService(t)
	m := newMarket(t, s)
	m.offer(t, "good", "1.0.0", simplePlugin("good", "1.0.0"))

	m.offer(t, "badsum", "1.0.0", simplePlugin("badsum", "1.0.0"))
	m.listings[1].SHA256 = strings.Repeat("0", 64)

	m.offer(t, "nosum", "1.0.0", simplePlugin("nosum", "1.0.0"))
	m.listings[2].SHA256 = "abc"

	m.offer(t, "plain", "1.0.0", simplePlugin("plain", "1.0.0"))
	m.listings[3].Download = "http://example.com/plain.zip"

	m.offer(t, "liar", "1.0.0", simplePlugin("other", "1.0.0"))
	m.offer(t, "stale", "2.0.0", simplePlugin("stale", "1.0.0"))

	m.offer(t, "gone", "1.0.0", simplePlugin("gone", "1.0.0"))
	delete(m.zips, "/files/gone-1.0.0.zip")

	m.offer(t, "badlink", "1.0.0", simplePlugin("badlink", "1.0.0"))
	m.listings[len(m.listings)-1].Download = "https://exa mple.com/%zz"

	m.offer(t, "notzip", "1.0.0", nil)
	m.zips["/files/notzip-1.0.0.zip"] = []byte("not a zip")
	sum := sha256.Sum256([]byte("not a zip"))
	m.listings[len(m.listings)-1].SHA256 = hex.EncodeToString(sum[:])

	for id, want := range map[string]string{
		"missing": "has no plugin",
		"badsum":  "doesn't match",
		"nosum":   "no valid SHA-256",
		"plain":   "HTTPS",
		"liar":    "not liar 1.0.0",
		"stale":   "not stale 2.0.0",
		"gone":    "404",
		"badlink": "broken",
		"notzip":  "not a zip",
	} {
		if _, err := s.InstallFromMarketplace(id); err == nil || !strings.Contains(err.Error(), want) {
			t.Errorf("%s: %v, want %q", id, err, want)
		}
	}
	if *changed != 0 {
		t.Errorf("windows told %d times", *changed)
	}
	assertNoLeftovers(t, s)

	m.srv.Close()
	if _, err := s.InstallFromMarketplace("good"); err == nil {
		t.Error("installed from a marketplace that is down")
	}
}

func TestInstallFromMarketplaceWithoutFolder(t *testing.T) {
	s := newService("1.7.0", nil, "")
	m := newMarket(t, s)
	m.offer(t, "a", "1.0.0", simplePlugin("a", "1.0.0"))
	if _, err := s.InstallFromMarketplace("a"); err == nil {
		t.Error("installed without a folder")
	}
}

func TestSaveChecked(t *testing.T) {
	dir := t.TempDir()
	big := strings.NewReader(strings.Repeat("a", maxDownload+1))
	if err := saveChecked(big, filepath.Join(dir, "big"), nil); err == nil || !strings.Contains(err.Error(), "larger") {
		t.Errorf("too large: %v", err)
	}
	if err := saveChecked(strings.NewReader("x"), filepath.Join(dir, "none", "f"), nil); err == nil {
		t.Error("wrote into a missing folder")
	}
}
