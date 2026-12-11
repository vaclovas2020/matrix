package update

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/wailsapp/wails/v3/pkg/updater"
)

func TestNewSignedProviderDefaults(t *testing.T) {
	p, err := newSignedProvider("o/r", "", nil)
	if err != nil {
		t.Fatal(err)
	}
	if p.base != "https://api.github.com" {
		t.Errorf("base = %q, want the GitHub API", p.base)
	}
	if p.client == nil || p.client.Timeout == 0 {
		t.Errorf("client = %+v, want one with a timeout", p.client)
	}

	p, err = newSignedProvider("o/r", "https://ghe.example.test/api/v3/", nil)
	if err != nil {
		t.Fatal(err)
	}
	if p.base != "https://ghe.example.test/api/v3" {
		t.Errorf("base = %q, want the trailing slash dropped", p.base)
	}
}

func TestNewSignedProviderRejectsBadRepository(t *testing.T) {
	if _, err := newSignedProvider("", "", nil); err == nil {
		t.Fatal("expected an error for an empty repository")
	}
}

func TestReleaseWithoutChecksumIsRejected(t *testing.T) {
	var srv *httptest.Server
	srv = httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path != "/repos/o/r/releases/latest" {
			http.NotFound(w, r)
			return
		}
		_ = json.NewEncoder(w).Encode(map[string]any{
			"tag_name": "v2.0.0", "name": "Matrix v2.0.0",
			"published_at": time.Now().UTC().Format(time.RFC3339),
			"assets": []map[string]any{{
				"id": 1, "name": zipName, "size": 3,
				"url":                  srv.URL + "/download/" + zipName,
				"browser_download_url": srv.URL + "/download/" + zipName,
			}},
		})
	}))
	t.Cleanup(srv.Close)

	p, err := newSignedProvider("o/r", srv.URL, srv.Client())
	if err != nil {
		t.Fatal(err)
	}
	rel, err := p.Check(context.Background(), updater.CheckRequest{CurrentVersion: "1.0.0", Platform: "darwin", Arch: "arm64"})
	if err == nil {
		t.Fatalf("accepted a release without checksums: %+v", rel)
	}
}

func TestCheckPassesOnProviderErrors(t *testing.T) {
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		http.Error(w, "boom", http.StatusInternalServerError)
	}))
	t.Cleanup(srv.Close)
	p, err := newSignedProvider("o/r", srv.URL, srv.Client())
	if err != nil {
		t.Fatal(err)
	}
	if _, err := p.Check(context.Background(), updater.CheckRequest{CurrentVersion: "1.0.0", Platform: "darwin", Arch: "arm64"}); err == nil {
		t.Fatal("expected the GitHub error to be returned")
	}
}

// signatureServer serves the release tagged v1 with the given body for the
// tag endpoint and sig as the "a.zip.sig" asset (404 when sig is "").
func signatureServer(t *testing.T, release func(base string) string, sig string) *signedProvider {
	t.Helper()
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/repos/o/r/releases/tags/v1":
			if got := r.Header.Get("Accept"); got != "application/vnd.github+json" {
				t.Errorf("Accept = %q", got)
			}
			fmt.Fprint(w, release("http://"+r.Host))
		case "/download/a.zip.sig":
			if sig == "" {
				http.NotFound(w, r)
				return
			}
			fmt.Fprint(w, sig)
		default:
			http.NotFound(w, r)
		}
	}))
	t.Cleanup(srv.Close)
	p, err := newSignedProvider("o/r", srv.URL, srv.Client())
	if err != nil {
		t.Fatal(err)
	}
	return p
}

func withSigAsset(base string) string {
	return `{"assets":[{"name":"other","browser_download_url":"` + base + `/download/other"},` +
		`{"name":"a.zip.sig","browser_download_url":"` + base + `/download/a.zip.sig"}]}`
}

func TestFetchSignature(t *testing.T) {
	good := b64(64)
	p := signatureServer(t, withSigAsset, good+"\n")
	sig, err := p.fetchSignature(context.Background(), "v1", "a.zip.sig")
	if err != nil {
		t.Fatal(err)
	}
	if len(sig) != 64 {
		t.Fatalf("got a %d-byte signature, want 64", len(sig))
	}
}

func TestFetchSignatureErrors(t *testing.T) {
	ctx := context.Background()
	for name, tc := range map[string]struct {
		tag     string
		release func(string) string
		sig     string
		want    string
	}{
		"unknown tag":       {tag: "", release: withSigAsset, sig: b64(64), want: "release tag unknown"},
		"missing release":   {tag: "v2", release: withSigAsset, sig: b64(64), want: "HTTP 404"},
		"bad release JSON":  {tag: "v1", release: func(string) string { return "{" }, sig: b64(64), want: "JSON"},
		"no signature":      {tag: "v1", release: func(string) string { return `{"assets":[]}` }, want: "not signed"},
		"signature missing": {tag: "v1", release: withSigAsset, sig: "", want: "download a.zip.sig: HTTP 404"},
		"bad signature":     {tag: "v1", release: withSigAsset, sig: "short", want: "signature"},
	} {
		t.Run(name, func(t *testing.T) {
			p := signatureServer(t, tc.release, tc.sig)
			_, err := p.fetchSignature(ctx, tc.tag, "a.zip.sig")
			if err == nil || !strings.Contains(err.Error(), tc.want) {
				t.Fatalf("got %v, want an error mentioning %q", err, tc.want)
			}
		})
	}
}

func TestGetErrors(t *testing.T) {
	srv := httptest.NewServer(http.NotFoundHandler())
	p, err := newSignedProvider("o/r", srv.URL, srv.Client())
	if err != nil {
		t.Fatal(err)
	}
	srv.Close()
	ctx := context.Background()
	if _, err := p.get(ctx, "://not a url", "", 10); err == nil {
		t.Error("expected an error for a malformed URL")
	}
	if _, err := p.get(ctx, srv.URL+"/x", "", 10); err == nil {
		t.Error("expected an error from a closed server")
	}
}

func TestGetLimitsTheBody(t *testing.T) {
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		fmt.Fprint(w, strings.Repeat("x", 100))
	}))
	t.Cleanup(srv.Close)
	p, err := newSignedProvider("o/r", srv.URL, srv.Client())
	if err != nil {
		t.Fatal(err)
	}
	body, err := p.get(context.Background(), srv.URL, "", 10)
	if err != nil || len(body) != 10 {
		t.Fatalf("got %d bytes, %v; want 10", len(body), err)
	}
}
