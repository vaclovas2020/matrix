package update

import (
	"encoding/base64"
	"path/filepath"
	"strings"
	"testing"
)

func b64(n int) string { return base64.StdEncoding.EncodeToString(make([]byte, n)) }

func TestParseKeysAndSignatureRejectBadInput(t *testing.T) {
	parsers := map[string]func(string) error{
		"private key": func(s string) error { _, err := ParsePrivateKey(s); return err },
		"public key":  func(s string) error { _, err := ParsePublicKey(s); return err },
		"signature":   func(s string) error { _, err := DecodeSignature(s); return err },
	}
	for name, parse := range parsers {
		for input, want := range map[string]string{
			"not base64!": "not valid base64",
			b64(5):        "",
			"":            "",
		} {
			err := parse(input)
			if err == nil {
				t.Errorf("%s %q: accepted", name, input)
				continue
			}
			if want != "" && !strings.Contains(err.Error(), want) {
				t.Errorf("%s %q: error %q, want it to mention %q", name, input, err, want)
			}
		}
	}
}

func TestParseKeysAcceptSurroundingWhitespace(t *testing.T) {
	seed, pub, err := GenerateKey()
	if err != nil {
		t.Fatal(err)
	}
	if _, err := ParsePrivateKey("  " + seed + "\n"); err != nil {
		t.Errorf("private key: %v", err)
	}
	if _, err := ParsePublicKey(pub + "\n"); err != nil {
		t.Errorf("public key: %v", err)
	}
	if _, err := DecodeSignature(b64(64) + "\n"); err != nil {
		t.Errorf("signature: %v", err)
	}
}

func TestDigestFileMissingFile(t *testing.T) {
	if _, err := DigestFile(filepath.Join(t.TempDir(), "missing.zip")); err == nil {
		t.Fatal("expected an error for a missing file")
	}
}
