package update

import (
	"context"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
)

// serveReleases answers the releases endpoint with body and status.
func serveReleases(t *testing.T, status int, body string) {
	t.Helper()
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path != "/repos/"+Repository+"/releases" || r.URL.Query().Get("per_page") != "30" || r.Header.Get("Accept") != "application/vnd.github+json" {
			t.Errorf("asked for %s %v", r.URL, r.Header)
		}
		w.WriteHeader(status)
		_, _ = w.Write([]byte(body))
	}))
	old := releasesBaseURL
	releasesBaseURL = srv.URL
	t.Cleanup(func() {
		releasesBaseURL = old
		srv.Close()
	})
}

func TestReleases(t *testing.T) {
	serveReleases(t, http.StatusOK, `[
		{"tag_name": "v1.3.0", "name": "Matrix 1.3.0", "body": "## What's Changed\n* Things", "html_url": "https://github.com/x/1.3.0", "published_at": "2026-12-14T10:00:00Z"},
		{"tag_name": "v1.3.0-rc1", "name": "rc", "prerelease": true},
		{"tag_name": "v1.4.0", "name": "draft", "draft": true},
		{"tag_name": "v1.2.0", "name": "Matrix 1.2.0", "body": "Older", "html_url": "https://github.com/x/1.2.0", "published_at": "2026-12-12T21:00:42Z"}
	]`)
	got, err := NewService("dev").Releases(context.Background())
	if err != nil {
		t.Fatal(err)
	}
	want := []Release{
		{Version: "1.3.0", Name: "Matrix 1.3.0", Date: "2026-12-14T10:00:00Z", Notes: "## What's Changed\n* Things", URL: "https://github.com/x/1.3.0"},
		{Version: "1.2.0", Name: "Matrix 1.2.0", Date: "2026-12-12T21:00:42Z", Notes: "Older", URL: "https://github.com/x/1.2.0"},
	}
	if len(got) != len(want) || got[0] != want[0] || got[1] != want[1] {
		t.Fatalf("got %+v", got)
	}
}

func TestReleasesNone(t *testing.T) {
	serveReleases(t, http.StatusOK, `[]`)
	got, err := NewService("dev").Releases(context.Background())
	// An empty list, not null, for the frontend.
	if err != nil || got == nil || len(got) != 0 {
		t.Fatalf("got %#v %v", got, err)
	}
}

func TestReleasesFailures(t *testing.T) {
	serveReleases(t, http.StatusForbidden, `{"message": "rate limit"}`)
	if _, err := NewService("dev").Releases(context.Background()); err == nil || !strings.Contains(err.Error(), "403") {
		t.Errorf("refused: %v", err)
	}
	serveReleases(t, http.StatusOK, `not json`)
	if _, err := NewService("dev").Releases(context.Background()); err == nil || !strings.Contains(err.Error(), "reading the releases") {
		t.Errorf("garbled: %v", err)
	}
	releasesBaseURL = "http://127.0.0.1:1"
	if _, err := NewService("dev").Releases(context.Background()); err == nil {
		t.Error("no server")
	}
	releasesBaseURL = "://bad"
	if _, err := NewService("dev").Releases(context.Background()); err == nil {
		t.Error("bad URL")
	}
}
