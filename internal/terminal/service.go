// Package terminal provides interactive shells (local PTY or remote SSH) streamed to xterm.js.
package terminal

import (
	"context"
	"encoding/base64"
	"errors"
	"fmt"
	"io"
	"os/exec"
	"sync"
	"time"

	"github.com/vaclovas2020/matrix/internal/sshconn"
	"github.com/vaclovas2020/matrix/internal/window"
	"github.com/wailsapp/wails/v3/pkg/application"
	"golang.org/x/crypto/ssh"
)

// Events emitted to the frontend.
const (
	EventData = "term:data"
	EventExit = "term:exit"
)

// DataEvent carries base64-encoded terminal output (base64 keeps split UTF-8 sequences intact).
type DataEvent struct {
	ID   string `json:"id"`
	Data string `json:"data"`
}

// ExitEvent reports that a terminal's process ended.
type ExitEvent struct {
	ID    string `json:"id"`
	Error string `json:"error"`
	// Unexpected is set when the shell didn't simply end: the connection dropped, a signal
	// killed it, or it failed right after starting. The tab then stays open to show why.
	Unexpected bool `json:"unexpected"`
}

// startupGrace is how soon after starting a non-zero exit counts as a failed start.
const startupGrace = 2 * time.Second

// unexpectedExit classifies the result of waiting for a shell that ran for the given time.
// A non-zero status alone is normal: shells exit with the status of their last command.
func unexpectedExit(err error, ran time.Duration) bool {
	if err == nil {
		return false
	}
	var local *exec.ExitError
	var remote *ssh.ExitError
	switch {
	case errors.As(err, &local) && local.Exited():
	case errors.As(err, &remote) && remote.Signal() == "":
	default:
		return true
	}
	return ran < startupGrace
}

func init() {
	application.RegisterEvent[DataEvent](EventData)
	application.RegisterEvent[ExitEvent](EventExit)
}

// OpenOptions configures a new terminal.
type OpenOptions struct {
	// ID is chosen by the frontend so it can subscribe to output before the shell starts.
	ID string `json:"id"`
	// Kind is "local" or "remote".
	Kind string `json:"kind"`
	// ConnID is required for remote terminals.
	ConnID string `json:"connId"`
	Cwd    string `json:"cwd"`
	Cols   int    `json:"cols"`
	Rows   int    `json:"rows"`
	// Command, if set, is typed into the shell after it starts (e.g. "claude"), followed by
	// exit, so the terminal ends when the command does. A command that fails (exits with a
	// non-zero status) counts as an unexpected exit, so its tab stays open to show why.
	Command string `json:"command"`
}

type session interface {
	io.Writer
	Resize(cols, rows int) error
	Close() error
}

// Service is the Wails-bound terminal service.
type Service struct {
	reg   *sshconn.Registry
	mu    sync.Mutex
	terms map[string]session
	// owners maps a terminal to the window that opened it, which alone gets its output.
	owners map[string]window.Target
	emit   func(to window.Target, name string, data any) // overridable for tests
}

// NewService creates the terminal service.
func NewService(reg *sshconn.Registry) *Service {
	return &Service{
		reg:    reg,
		terms:  map[string]session{},
		owners: map[string]window.Target{},
		emit:   window.Emit,
	}
}

// ServiceShutdown closes every terminal.
func (s *Service) ServiceShutdown() error {
	s.mu.Lock()
	terms := s.terms
	s.terms = map[string]session{}
	s.owners = map[string]window.Target{}
	s.mu.Unlock()
	for _, t := range terms {
		_ = t.Close()
	}
	return nil
}

// Open starts a shell for the window that asks. Output arrives in that window via
// "term:data" events; "term:exit" signals the end.
func (s *Service) Open(ctx context.Context, opts OpenOptions) error {
	return s.open(window.From(ctx), opts)
}

func (s *Service) open(owner window.Target, opts OpenOptions) error {
	if opts.ID == "" {
		return errors.New("terminal id is required")
	}
	if opts.Cols <= 0 {
		opts.Cols = 80
	}
	if opts.Rows <= 0 {
		opts.Rows = 24
	}
	s.mu.Lock()
	_, dup := s.terms[opts.ID]
	s.mu.Unlock()
	if dup {
		return fmt.Errorf("terminal %s already exists", opts.ID)
	}

	var (
		sess session
		out  io.Reader
		wait func() error
		err  error
	)
	switch opts.Kind {
	case "local":
		sess, out, wait, err = startLocal(opts)
	case "remote":
		var c *sshconn.Conn
		c, err = s.reg.Get(opts.ConnID)
		if err == nil {
			sess, out, wait, err = startRemote(c, opts)
		}
	default:
		err = fmt.Errorf("unknown terminal kind %q", opts.Kind)
	}
	if err != nil {
		return err
	}

	s.mu.Lock()
	s.terms[opts.ID] = sess
	s.owners[opts.ID] = owner
	s.mu.Unlock()

	go s.pump(owner, opts.ID, out, wait, sess, opts.Command != "")

	if opts.Command != "" {
		_, _ = sess.Write([]byte(commandLine(opts.Command)))
	}
	return nil
}

// Write sends user input to the terminal. Input for a terminal that isn't open, as it is
// still starting or has ended, is dropped: the frontend sends it regardless, and an error
// would only be logged.
func (s *Service) Write(id, data string) error {
	t, ok := s.get(id)
	if !ok {
		return nil
	}
	_, err := t.Write([]byte(data))
	return err
}

// Resize changes the terminal size. Like input, a size for a terminal that isn't open is
// dropped: a new tab is laid out while its shell starts, which it then starts at its size.
func (s *Service) Resize(id string, cols, rows int) error {
	if cols <= 0 || rows <= 0 {
		return nil
	}
	t, ok := s.get(id)
	if !ok {
		return nil
	}
	return t.Resize(cols, rows)
}

// Close terminates the terminal.
func (s *Service) Close(id string) {
	s.mu.Lock()
	t, ok := s.terms[id]
	delete(s.terms, id)
	delete(s.owners, id)
	s.mu.Unlock()
	if ok {
		_ = t.Close()
	}
}

// WindowClosed terminates the terminals the window opened. Called by the app, not the frontend.
//
//wails:ignore
func (s *Service) WindowClosed(windowID uint) {
	s.mu.Lock()
	var ids []string
	for id, owner := range s.owners {
		if window.ID(owner) == windowID {
			ids = append(ids, id)
		}
	}
	s.mu.Unlock()
	for _, id := range ids {
		s.Close(id)
	}
}

// get returns the terminal id, if it is open.
func (s *Service) get(id string) (session, bool) {
	s.mu.Lock()
	defer s.mu.Unlock()
	t, ok := s.terms[id]
	return t, ok
}

// commandLine is what's typed into the shell to run command and then end the shell with the
// command's status. The command keeps running in the shell rather than replacing it (exec),
// so job control still works: a command suspended with Ctrl+Z leaves the shell to resume it.
func commandLine(command string) string {
	return command + "; exit\r"
}

// pump forwards output to the frontend. It coalesces whatever is already buffered into a
// single event (keeps keystroke echo immediate while avoiding event floods from TUIs).
// A terminal that runs a command exits with the command's status, so any failure is unexpected.
func (s *Service) pump(owner window.Target, id string, r io.Reader, wait func() error, sess session, command bool) {
	const maxBatch = 256 << 10
	started := time.Now()
	chunks := make(chan []byte, 256)
	go func() {
		buf := make([]byte, 32<<10)
		for {
			n, err := r.Read(buf)
			if n > 0 {
				b := make([]byte, n)
				copy(b, buf[:n])
				chunks <- b
			}
			if err != nil {
				close(chunks)
				return
			}
		}
	}()

	var batch []byte
	for b := range chunks {
		batch = append(batch[:0], b...)
	drain:
		for len(batch) < maxBatch {
			select {
			case more, ok := <-chunks:
				if !ok {
					break drain
				}
				batch = append(batch, more...)
			default:
				break drain
			}
		}
		s.emit(owner, EventData, DataEvent{ID: id, Data: base64.StdEncoding.EncodeToString(batch)})
	}

	exit := ExitEvent{ID: id}
	if wait != nil {
		if err := wait(); err != nil {
			exit.Error = err.Error()
			exit.Unexpected = command || unexpectedExit(err, time.Since(started))
		}
	}
	s.mu.Lock()
	delete(s.terms, id)
	delete(s.owners, id)
	s.mu.Unlock()
	_ = sess.Close()
	s.emit(owner, EventExit, exit)
}
