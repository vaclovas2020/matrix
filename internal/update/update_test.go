package update

import (
	"context"
	"crypto/ed25519"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/wailsapp/wails/v3/pkg/updater"
)

const zipName = "matrix-darwin-universal-arm64-amd64.zip"

// fakeGitHub serves a release like the one .github/workflows/release.yml publishes.
func fakeGitHub(t *testing.T, tag string, payload []byte, sig string, withSig bool) *httptest.Server {
	t.Helper()
	sum := sha256.Sum256(payload)
	files := map[string]string{
		zipName:         string(payload),
		"Matrix-1.pkg":  "pkg bytes",
		"checksums.txt": hex.EncodeToString(sum[:]) + "  " + zipName + "\n",
	}
	if withSig {
		files[zipName+".sig"] = sig
	}
	var srv *httptest.Server
	release := func() map[string]any {
		var assets []map[string]any
		i := 0
		for _, name := range []string{"Matrix-1.pkg", zipName, zipName + ".sig", "checksums.txt"} {
			if _, ok := files[name]; !ok {
				continue
			}
			i++
			assets = append(assets, map[string]any{
				"id": i, "name": name, "size": len(files[name]),
				// Wails downloads through "url"; signedProvider reads "browser_download_url".
				"url":                  srv.URL + "/download/" + name,
				"browser_download_url": srv.URL + "/download/" + name,
			})
		}
		return map[string]any{
			"tag_name": tag, "name": "Matrix " + tag, "body": "notes",
			"published_at": time.Now().UTC().Format(time.RFC3339), "html_url": "https://example.test/r",
			"assets": assets,
		}
	}
	srv = httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch {
		case r.URL.Path == "/repos/o/r/releases/latest", r.URL.Path == "/repos/o/r/releases/tags/"+tag:
			_ = json.NewEncoder(w).Encode(release())
		case strings.HasPrefix(r.URL.Path, "/download/"):
			body, ok := files[strings.TrimPrefix(r.URL.Path, "/download/")]
			if !ok {
				http.NotFound(w, r)
				return
			}
			fmt.Fprint(w, body)
		default:
			http.NotFound(w, r)
		}
	}))
	t.Cleanup(srv.Close)
	return srv
}

func testKey(t *testing.T) (ed25519.PrivateKey, ed25519.PublicKey) {
	seed, pubB64, err := GenerateKey()
	if err != nil {
		t.Fatal(err)
	}
	priv, err := ParsePrivateKey(seed)
	if err != nil {
		t.Fatal(err)
	}
	pub, err := ParsePublicKey(pubB64)
	if err != nil {
		t.Fatal(err)
	}
	return priv, pub
}

func TestSignedProviderAttachesSignature(t *testing.T) {
	priv, pub := testKey(t)
	payload := []byte("pretend this is a zipped Matrix.app")
	sum := sha256.Sum256(payload)
	srv := fakeGitHub(t, "v1.2.0", payload, SignDigest(priv, sum[:]), true)

	p, err := newSignedProvider("o/r", srv.URL, srv.Client())
	if err != nil {
		t.Fatal(err)
	}
	for _, arch := range []string{"arm64", "amd64"} {
		rel, err := p.Check(context.Background(), updater.CheckRequest{CurrentVersion: "1.0.0", Platform: "darwin", Arch: arch})
		if err != nil {
			t.Fatalf("%s: %v", arch, err)
		}
		if rel == nil || rel.Version != "1.2.0" || rel.Artifact.Filename != zipName {
			t.Fatalf("%s: unexpected release %+v", arch, rel)
		}
		v := rel.Verification
		if v == nil || v.SignatureAlgo != "ed25519" || string(v.Digest) != string(sum[:]) {
			t.Fatalf("%s: bad verification %+v", arch, v)
		}
		if !ed25519.Verify(pub, v.Digest, v.Signature) {
			t.Fatalf("%s: attached signature does not verify", arch)
		}
	}

	// Already on the latest version: nothing to do.
	rel, err := p.Check(context.Background(), updater.CheckRequest{CurrentVersion: "1.2.0", Platform: "darwin", Arch: "arm64"})
	if err != nil || rel != nil {
		t.Fatalf("expected up to date, got %+v %v", rel, err)
	}
}

func TestUnsignedReleaseIsRejected(t *testing.T) {
	srv := fakeGitHub(t, "v2.0.0", []byte("payload"), "", false)
	p, err := newSignedProvider("o/r", srv.URL, srv.Client())
	if err != nil {
		t.Fatal(err)
	}
	_, err = p.Check(context.Background(), updater.CheckRequest{CurrentVersion: "1.0.0", Platform: "darwin", Arch: "arm64"})
	if err == nil || !strings.Contains(err.Error(), "not signed") {
		t.Fatalf("expected 'not signed' error, got %v", err)
	}
}

func TestSignFileRoundTrip(t *testing.T) {
	priv, pub := testKey(t)
	path := filepath.Join(t.TempDir(), "a.zip")
	if err := os.WriteFile(path, []byte("hello"), 0o644); err != nil {
		t.Fatal(err)
	}
	digest, err := DigestFile(path)
	if err != nil {
		t.Fatal(err)
	}
	sig, err := DecodeSignature(SignDigest(priv, digest))
	if err != nil {
		t.Fatal(err)
	}
	if !ed25519.Verify(pub, digest, sig) {
		t.Fatal("signature does not verify")
	}
	digest[0] ^= 1
	if ed25519.Verify(pub, digest, sig) {
		t.Fatal("tampered digest verified")
	}
}

func TestEmbeddedPublicKeyParses(t *testing.T) {
	if _, err := ParsePublicKey(PublicKey); err != nil {
		t.Fatal(err)
	}
}
