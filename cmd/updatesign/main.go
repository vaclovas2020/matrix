// Command updatesign manages the ed25519 key that signs Matrix updates.
//
//	go run ./cmd/updatesign genkey -out ~/.config/matrix/update-signing.key
//	UPDATE_SIGNING_KEY=... go run ./cmd/updatesign sign FILE   # writes FILE.sig
//	go run ./cmd/updatesign verify -pub BASE64 FILE            # checks FILE.sig
package main

import (
	"crypto/ed25519"
	"encoding/hex"
	"flag"
	"fmt"
	"os"
	"path/filepath"

	"github.com/vaclovas2020/matrix/internal/update"
)

func main() {
	if len(os.Args) < 2 {
		usage()
	}
	var err error
	switch os.Args[1] {
	case "genkey":
		err = genkey(os.Args[2:])
	case "sign":
		err = sign(os.Args[2:])
	case "verify":
		err = verify(os.Args[2:])
	default:
		usage()
	}
	if err != nil {
		fmt.Fprintln(os.Stderr, "updatesign:", err)
		os.Exit(1)
	}
}

func usage() {
	fmt.Fprintln(os.Stderr, "usage: updatesign genkey -out PATH | sign FILE... | verify -pub KEY FILE")
	os.Exit(2)
}

func genkey(args []string) error {
	fs := flag.NewFlagSet("genkey", flag.ExitOnError)
	out := fs.String("out", "", "where to write the private key (required, must not exist)")
	_ = fs.Parse(args)
	if *out == "" {
		return fmt.Errorf("-out is required")
	}
	seed, pub, err := update.GenerateKey()
	if err != nil {
		return err
	}
	if err := os.MkdirAll(filepath.Dir(*out), 0o700); err != nil {
		return err
	}
	f, err := os.OpenFile(*out, os.O_WRONLY|os.O_CREATE|os.O_EXCL, 0o600)
	if err != nil {
		return err
	}
	if _, err := fmt.Fprintln(f, seed); err != nil {
		f.Close()
		return err
	}
	if err := f.Close(); err != nil {
		return err
	}
	fmt.Fprintf(os.Stderr, "private key written to %s (keep it secret and backed up)\n", *out)
	fmt.Println(pub) // public key on stdout
	return nil
}

func sign(files []string) error {
	keyText := os.Getenv("UPDATE_SIGNING_KEY")
	if keyText == "" {
		return fmt.Errorf("UPDATE_SIGNING_KEY is not set")
	}
	priv, err := update.ParsePrivateKey(keyText)
	if err != nil {
		return err
	}
	if len(files) == 0 {
		return fmt.Errorf("no files to sign")
	}
	for _, path := range files {
		digest, err := update.DigestFile(path)
		if err != nil {
			return err
		}
		if err := os.WriteFile(path+".sig", []byte(update.SignDigest(priv, digest)+"\n"), 0o644); err != nil {
			return err
		}
		fmt.Printf("signed %s (sha256 %s)\n", path, hex.EncodeToString(digest))
	}
	return nil
}

func verify(args []string) error {
	fs := flag.NewFlagSet("verify", flag.ExitOnError)
	pubText := fs.String("pub", update.PublicKey, "base64 public key")
	_ = fs.Parse(args)
	if fs.NArg() != 1 {
		return fmt.Errorf("expected one file")
	}
	path := fs.Arg(0)
	pub, err := update.ParsePublicKey(*pubText)
	if err != nil {
		return err
	}
	digest, err := update.DigestFile(path)
	if err != nil {
		return err
	}
	text, err := os.ReadFile(path + ".sig")
	if err != nil {
		return err
	}
	sig, err := update.DecodeSignature(string(text))
	if err != nil {
		return err
	}
	if !ed25519.Verify(pub, digest, sig) {
		return fmt.Errorf("%s: signature does NOT match", path)
	}
	fmt.Printf("%s: signature OK\n", path)
	return nil
}
