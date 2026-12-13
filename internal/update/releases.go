package update

import (
	"context"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"strings"
	"time"
)

// Release is a published release of Matrix, for the release notes.
type Release struct {
	Version string `json:"version"` // without the "v" of its tag: "1.3.0"
	Name    string `json:"name"`
	Date    string `json:"date"`  // when it was published, RFC 3339
	Notes   string `json:"notes"` // markdown
	URL     string `json:"url"`   // its page on GitHub
}

// releaseCount is how many of the latest releases Releases lists.
const releaseCount = 30

// Overridable for tests.
var (
	releasesBaseURL = "https://api.github.com"
	releasesClient  = &http.Client{Timeout: 15 * time.Second}
)

// Releases lists the latest published releases, newest first, with their notes.
// Pre-releases are left out. It works in development builds too.
func (s *Service) Releases(ctx context.Context) ([]Release, error) {
	endpoint := fmt.Sprintf("%s/repos/%s/releases?per_page=%d", releasesBaseURL, Repository, releaseCount)
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, endpoint, nil)
	if err != nil {
		return nil, err
	}
	req.Header.Set("Accept", "application/vnd.github+json")
	resp, err := releasesClient.Do(req)
	if err != nil {
		return nil, err
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		return nil, fmt.Errorf("GitHub answered %s", resp.Status)
	}
	var found []struct {
		Tag        string `json:"tag_name"`
		Name       string `json:"name"`
		Body       string `json:"body"`
		URL        string `json:"html_url"`
		Published  string `json:"published_at"`
		Draft      bool   `json:"draft"`
		Prerelease bool   `json:"prerelease"`
	}
	if err := json.NewDecoder(io.LimitReader(resp.Body, 4<<20)).Decode(&found); err != nil {
		return nil, fmt.Errorf("reading the releases: %w", err)
	}
	releases := []Release{}
	for _, r := range found {
		if r.Draft || r.Prerelease {
			continue
		}
		releases = append(releases, Release{
			Version: strings.TrimPrefix(r.Tag, "v"),
			Name:    r.Name,
			Date:    r.Published,
			Notes:   r.Body,
			URL:     r.URL,
		})
	}
	return releases, nil
}
