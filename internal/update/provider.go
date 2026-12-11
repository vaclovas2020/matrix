package update

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"strings"
	"time"

	"github.com/wailsapp/wails/v3/pkg/updater"
	"github.com/wailsapp/wails/v3/pkg/updater/providers/github"
)

// ChecksumAsset is the release asset holding `sha256sum`-style lines.
const ChecksumAsset = "checksums.txt"

// signedProvider is the Wails GitHub Releases provider plus the release's
// "<artifact>.sig" signature. The Updater verifies that signature against the
// public key compiled into the app and refuses the update if it is missing or
// wrong.
type signedProvider struct {
	*github.Provider
	repo   string
	base   string
	client *http.Client
}

func newSignedProvider(repo, baseURL string, client *http.Client) (*signedProvider, error) {
	if client == nil {
		client = &http.Client{Timeout: 30 * time.Second}
	}
	gp, err := github.New(github.Config{
		Repository:    repo,
		BaseURL:       baseURL,
		ChecksumAsset: ChecksumAsset,
		HTTPClient:    client,
	})
	if err != nil {
		return nil, err
	}
	base := strings.TrimRight(baseURL, "/")
	if base == "" {
		base = "https://api.github.com"
	}
	return &signedProvider{Provider: gp, repo: repo, base: base, client: client}, nil
}

// Check implements updater.Provider.
func (p *signedProvider) Check(ctx context.Context, req updater.CheckRequest) (*updater.Release, error) {
	rel, err := p.Provider.Check(ctx, req)
	if err != nil || rel == nil {
		return rel, err
	}
	if rel.Verification == nil || len(rel.Verification.Digest) == 0 {
		return nil, fmt.Errorf("release %s has no %s entry for %s", rel.Version, ChecksumAsset, rel.Artifact.Filename)
	}
	tag, _ := rel.Metadata["github.release.tag"].(string)
	sig, err := p.fetchSignature(ctx, tag, rel.Artifact.Filename+".sig")
	if err != nil {
		return nil, fmt.Errorf("release %s: %w", rel.Version, err)
	}
	rel.Verification.SignatureAlgo = "ed25519"
	rel.Verification.Signature = sig
	return rel, nil
}

func (p *signedProvider) fetchSignature(ctx context.Context, tag, assetName string) ([]byte, error) {
	if tag == "" {
		return nil, errors.New("release tag unknown")
	}
	endpoint := p.base + "/repos/" + p.repo + "/releases/tags/" + url.PathEscape(tag)
	var rel struct {
		Assets []struct {
			Name string `json:"name"`
			URL  string `json:"browser_download_url"`
		} `json:"assets"`
	}
	if err := p.getJSON(ctx, endpoint, &rel); err != nil {
		return nil, err
	}
	for _, a := range rel.Assets {
		if a.Name != assetName {
			continue
		}
		body, err := p.get(ctx, a.URL, "", 4096)
		if err != nil {
			return nil, fmt.Errorf("download %s: %w", assetName, err)
		}
		return DecodeSignature(string(body))
	}
	return nil, fmt.Errorf("release is not signed (no %s asset)", assetName)
}

func (p *signedProvider) getJSON(ctx context.Context, endpoint string, v any) error {
	body, err := p.get(ctx, endpoint, "application/vnd.github+json", 4<<20)
	if err != nil {
		return err
	}
	return json.Unmarshal(body, v)
}

func (p *signedProvider) get(ctx context.Context, endpoint, accept string, limit int64) ([]byte, error) {
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, endpoint, nil)
	if err != nil {
		return nil, err
	}
	if accept != "" {
		req.Header.Set("Accept", accept)
	}
	resp, err := p.client.Do(req)
	if err != nil {
		return nil, err
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		return nil, fmt.Errorf("HTTP %d from %s", resp.StatusCode, endpoint)
	}
	return io.ReadAll(io.LimitReader(resp.Body, limit))
}
