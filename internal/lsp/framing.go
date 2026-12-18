package lsp

import (
	"bufio"
	"bytes"
	"errors"
	"fmt"
	"io"
	"strconv"
	"strings"
)

// maxMessage is the largest message a server may send. A bigger one ends the server, as
// something is wrong with it.
const maxMessage = 64 << 20

// maxHeaderLine is the longest header line read. Text a shell profile prints may be longer:
// it is skipped piece by piece.
const maxHeaderLine = 4 << 10

const lengthHeader = "content-length:"

// reader splits a server's output into whole messages, each the body that follows a
// Content-Length header and a blank line.
type reader struct {
	r   *bufio.Reader
	max int
}

func newReader(r io.Reader, max int) *reader {
	return &reader{r: bufio.NewReaderSize(r, maxHeaderLine), max: max}
}

// next returns the next message's body. It returns io.EOF once the output ends between
// messages, and io.ErrUnexpectedEOF when it ends inside one. Text before a message's
// Content-Length header, as a shell profile may print, is skipped.
func (r *reader) next() ([]byte, error) {
	length := 0
	started := false
	for {
		line, err := r.line()
		if err != nil {
			if errors.Is(err, io.EOF) || errors.Is(err, io.ErrUnexpectedEOF) {
				if started {
					return nil, io.ErrUnexpectedEOF
				}
				return nil, io.EOF
			}
			return nil, err
		}
		if !started {
			// Anything before the header is noise; the header may even follow noise on
			// the same line, as when a profile prints text without a newline.
			i := strings.Index(strings.ToLower(line), lengthHeader)
			if i < 0 {
				continue
			}
			line = line[i:]
			started = true
		}
		// The first header is always Content-Length, so it is known by the blank line.
		if line == "" {
			break
		}
		name, value, ok := strings.Cut(line, ":")
		if !ok {
			return nil, fmt.Errorf("the language server sent a bad header: %q", line)
		}
		if strings.EqualFold(strings.TrimSpace(name), "content-length") {
			n, err := strconv.Atoi(strings.TrimSpace(value))
			if err != nil || n < 0 {
				return nil, fmt.Errorf("the language server sent a bad Content-Length: %q", value)
			}
			if n > r.max {
				return nil, fmt.Errorf("the language server sent a message of %d bytes, more than the %d allowed", n, r.max)
			}
			length = n
		}
		// Other headers, such as Content-Type, change nothing.
	}
	body := make([]byte, length)
	if _, err := io.ReadFull(r.r, body); err != nil {
		if errors.Is(err, io.EOF) {
			err = io.ErrUnexpectedEOF
		}
		return nil, err
	}
	return body, nil
}

// line reads a line without its line ending. A line longer than maxHeaderLine comes in
// pieces, each returned as a line of its own: only noise is that long.
func (r *reader) line() (string, error) {
	b, err := r.r.ReadSlice('\n')
	if errors.Is(err, bufio.ErrBufferFull) {
		return string(b), nil
	}
	if err != nil {
		if len(b) > 0 && errors.Is(err, io.EOF) {
			// Output that ends without a newline can't hold a whole message.
			return "", io.ErrUnexpectedEOF
		}
		return "", err
	}
	return string(bytes.TrimRight(b, "\r\n")), nil
}

// frame returns body with the header that goes before it.
func frame(body []byte) []byte {
	head := "Content-Length: " + strconv.Itoa(len(body)) + "\r\n\r\n"
	return append([]byte(head), body...)
}

// tail keeps the last bytes written to it, such as the end of a server's error output.
type tail struct {
	max int
	buf []byte
}

func (t *tail) Write(p []byte) (int, error) {
	t.buf = append(t.buf, p...)
	if over := len(t.buf) - t.max; over > 0 {
		t.buf = append(t.buf[:0], t.buf[over:]...)
	}
	return len(p), nil
}

func (t *tail) String() string { return strings.TrimSpace(strings.ToValidUTF8(string(t.buf), "")) }
