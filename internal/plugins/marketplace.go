package plugins

import (
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"os"
	"strings"

	"github.com/vaclovas2020/matrix/internal/semver"
)

// DefaultMarketplace is where the Plugins page finds plugins to install.
const DefaultMarketplace = "https://marketplace.matrixcode.app"

// cataloguePath is where a marketplace lists its plugins, below its base URL:
//
//	{"plugins": [{"id", "name", "version", "description", "author", "download", "sha256"}]}
//
// download is the URL of the plugin's .zip, absolute or relative to the base URL, and
// sha256 the hex digest of that zip.
const cataloguePath = "/api/v1/plugins"

// Limits on what is read from the marketplace.
const (
	maxCatalogue = 4 << 20
	maxDownload  = 20 << 20
)

// Listing is a plugin the marketplace offers.
type Listing struct {
	ID          string `json:"id"`
	Name        string `json:"name"`
	Version     string `json:"version"`
	Description string `json:"description"`
	Author      string `json:"author"`
	Download    string `json:"download"`
	SHA256      string `json:"sha256"`
	// Installed is the version of this plugin installed already, or "".
	Installed string `json:"installed"`
	// Newer is whether this version is newer than the one installed.
	Newer bool `json:"newer"`
}

// Catalogue lists the plugins the marketplace offers, and which of them are installed.
func (s *Service) Catalogue() ([]Listing, error) {
	list, err := s.fetchCatalogue()
	if err != nil {
		return nil, err
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	for i := range list {
		s.markInstalled(&list[i])
	}
	return list, nil
}

// markInstalled sets which version of a listing is installed, and whether the listing is
// newer; s.mu is held.
func (s *Service) markInstalled(l *Listing) {
	l.Installed = s.installedVersion(l.ID)
	l.Newer = l.Installed != "" && l.Installed != "?" && semver.Compare(l.Version, l.Installed) > 0
}

func (s *Service) fetchCatalogue() ([]Listing, error) {
	resp, err := s.client.Get(strings.TrimRight(s.marketplace, "/") + cataloguePath)
	if err != nil {
		return nil, fmt.Errorf("the marketplace can't be reached: %w", err)
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		return nil, fmt.Errorf("the marketplace answered %s", resp.Status)
	}
	var body struct {
		Plugins []Listing `json:"plugins"`
	}
	if err := json.NewDecoder(io.LimitReader(resp.Body, maxCatalogue)).Decode(&body); err != nil {
		return nil, fmt.Errorf("the marketplace sent a list that can't be read: %w", err)
	}
	// Entries that couldn't be installed anyway are left out.
	list := []Listing{}
	for _, l := range body.Plugins {
		if validID(l.ID) && semver.Valid(l.Version) && strings.TrimSpace(l.Name) != "" && l.Download != "" && !s.isBuiltin(l.ID) {
			l.Installed, l.Newer = "", false
			list = append(list, l)
		}
	}
	return list, nil
}

// InstallFromMarketplace downloads the plugin the marketplace lists as id and installs it,
// replacing any version installed before. The download must match the listed digest and be
// the plugin and version listed.
func (s *Service) InstallFromMarketplace(id string) (Plugin, error) {
	s.installMu.Lock()
	defer s.installMu.Unlock()
	list, err := s.fetchCatalogue()
	if err != nil {
		return Plugin{}, err
	}
	i := -1
	for j := range list {
		if list[j].ID == id {
			i = j
		}
	}
	if i < 0 {
		return Plugin{}, fmt.Errorf("the marketplace has no plugin %q", id)
	}
	return s.installListing(list[i])
}

// installListing downloads a listing's plugin and installs it; s.installMu is held.
func (s *Service) installListing(l Listing) (Plugin, error) {
	zipPath, cleanup, err := s.download(l)
	if err != nil {
		return Plugin{}, err
	}
	defer cleanup()
	st, err := s.stage(zipPath)
	if err != nil {
		return Plugin{}, err
	}
	if st.manifest.ID != l.ID || st.manifest.Version != l.Version {
		st.discard()
		return Plugin{}, fmt.Errorf("the download is %s %s, not %s %s as listed", st.manifest.ID, st.manifest.Version, l.ID, l.Version)
	}
	return s.install(st)
}

// download fetches a listing's zip over HTTPS into a temporary file and checks its digest.
func (s *Service) download(l Listing) (path string, cleanup func(), err error) {
	if s.dir == "" {
		return "", nil, errors.New("plugins can't be installed: there is no folder to keep them in")
	}
	base, err := url.Parse(strings.TrimRight(s.marketplace, "/") + "/")
	if err != nil {
		return "", nil, err
	}
	u, err := base.Parse(l.Download)
	if err != nil {
		return "", nil, fmt.Errorf("the download link of %s is broken: %w", l.Name, err)
	}
	if u.Scheme != "https" {
		return "", nil, fmt.Errorf("%s is not downloaded over HTTPS, so it isn't installed", l.Name)
	}
	want, err := hex.DecodeString(l.SHA256)
	if err != nil || len(want) != sha256.Size {
		return "", nil, fmt.Errorf("the marketplace lists no valid SHA-256 for %s", l.Name)
	}
	resp, err := s.client.Get(u.String())
	if err != nil {
		return "", nil, fmt.Errorf("downloading %s: %w", l.Name, err)
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		return "", nil, fmt.Errorf("downloading %s: the marketplace answered %s", l.Name, resp.Status)
	}
	if err := os.MkdirAll(s.dir, 0o755); err != nil {
		return "", nil, err
	}
	dir, err := os.MkdirTemp(s.dir, ".download-")
	if err != nil {
		return "", nil, err
	}
	cleanup = func() { _ = os.RemoveAll(dir) }
	path = dir + "/" + l.ID + ".zip"
	if err := saveChecked(resp.Body, path, want); err != nil {
		cleanup()
		return "", nil, fmt.Errorf("downloading %s: %w", l.Name, err)
	}
	return path, cleanup, nil
}

// saveChecked writes r to path, failing if it is larger than maxDownload or its SHA-256
// isn't want.
func saveChecked(r io.Reader, path string, want []byte) error {
	f, err := os.Create(path)
	if err != nil {
		return err
	}
	h := sha256.New()
	n, err := io.Copy(io.MultiWriter(f, h), io.LimitReader(r, maxDownload+1))
	if cerr := f.Close(); err == nil {
		err = cerr
	}
	switch {
	case err != nil:
		return err
	case n > maxDownload:
		return fmt.Errorf("the plugin is larger than %d MB", maxDownload>>20)
	case !equalDigest(h.Sum(nil), want):
		return errors.New("the download doesn't match the marketplace's SHA-256")
	}
	return nil
}

func equalDigest(a, b []byte) bool { return hex.EncodeToString(a) == hex.EncodeToString(b) }
