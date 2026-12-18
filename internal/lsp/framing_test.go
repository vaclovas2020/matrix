package lsp

import (
	"errors"
	"io"
	"strings"
	"testing"
	"testing/iotest"
)

func readAll(t *testing.T, r *reader) ([]string, error) {
	t.Helper()
	var got []string
	for {
		msg, err := r.next()
		if err != nil {
			return got, err
		}
		got = append(got, string(msg))
	}
}

func TestReaderSplitsMessages(t *testing.T) {
	in := string(frame([]byte(`{"a":1}`))) + "Content-Type: application/vscode-jsonrpc; charset=utf-8\r\ncontent-length: 7\r\n\r\n{\"b\":2}" + string(frame([]byte("{}")))
	// One byte at a time, as a slow connection may deliver it.
	got, err := readAll(t, newReader(iotest.OneByteReader(strings.NewReader(in)), maxMessage))
	if !errors.Is(err, io.EOF) {
		t.Fatalf("ended with %v, want EOF", err)
	}
	if want := []string{`{"a":1}`, `{"b":2}`, "{}"}; strings.Join(got, "|") != strings.Join(want, "|") {
		t.Fatalf("got %q, want %q", got, want)
	}
}

func TestReaderSkipsProfileNoise(t *testing.T) {
	noise := "Welcome to box!\n" + strings.Repeat("=", 3*maxHeaderLine) + "\nLast login: today"
	in := noise + string(frame([]byte(`{"x":"é"}`)))
	got, err := readAll(t, newReader(strings.NewReader(in), maxMessage))
	if !errors.Is(err, io.EOF) || len(got) != 1 || got[0] != `{"x":"é"}` {
		t.Fatalf("got %q, %v", got, err)
	}
}

func TestReaderEnds(t *testing.T) {
	for _, tc := range []struct {
		name, in string
		want     error
		text     string
	}{
		{"nothing", "", io.EOF, ""},
		{"only noise", "motd\nno newline at the end", io.EOF, ""},
		{"inside the headers", "Content-Length: 5\r\n", io.ErrUnexpectedEOF, ""},
		{"inside a header", "Content-Length: 5\r\nContent-Ty", io.ErrUnexpectedEOF, ""},
		{"inside the body", "Content-Length: 5\r\n\r\n{}", io.ErrUnexpectedEOF, ""},
		{"headers without a length", "Content-Length: 2\r\n\r\n{}Content-Type: x\r\n\r\n", io.EOF, ""},
		{"bad length", "Content-Length: two\r\n\r\n", nil, "bad Content-Length"},
		{"negative length", "Content-Length: -1\r\n\r\n", nil, "bad Content-Length"},
		{"too long", "Content-Length: 2000\r\n\r\n", nil, "more than the 1000 allowed"},
		{"bad header", "Content-Length: 2\r\nnonsense\r\n\r\n{}", nil, "bad header"},
	} {
		t.Run(tc.name, func(t *testing.T) {
			r := newReader(strings.NewReader(tc.in), 1000)
			_, err := readAll(t, r)
			if tc.want != nil && !errors.Is(err, tc.want) {
				t.Fatalf("ended with %v, want %v", err, tc.want)
			}
			if tc.text != "" && (err == nil || !strings.Contains(err.Error(), tc.text)) {
				t.Fatalf("ended with %v, want %q", err, tc.text)
			}
		})
	}
}

func TestReaderPassesReadErrors(t *testing.T) {
	boom := errors.New("boom")
	if _, err := newReader(iotest.ErrReader(boom), maxMessage).next(); !errors.Is(err, boom) {
		t.Fatalf("got %v, want boom", err)
	}
}

func TestTailKeepsTheEnd(t *testing.T) {
	tl := &tail{max: 8}
	_, _ = tl.Write([]byte("hello "))
	_, _ = tl.Write([]byte("world\n"))
	if got := tl.String(); got != "o world" {
		t.Fatalf("got %q", got)
	}
}
