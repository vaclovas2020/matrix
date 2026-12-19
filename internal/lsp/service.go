// Package lsp runs language servers for the editor, on this Mac or on an SSH host, and
// passes their messages to the window that started them. The frontend speaks the Language
// Server Protocol itself: Go only starts the servers and splits their output into messages.
package lsp

import (
	"context"
	"errors"
	"fmt"
	"io"
	"os/exec"
	"strings"
	"sync"
	"time"

	"github.com/vaclovas2020/matrix/internal/remotefs"
	"github.com/vaclovas2020/matrix/internal/shell"
	"github.com/vaclovas2020/matrix/internal/sshconn"
	"github.com/vaclovas2020/matrix/internal/window"
	"github.com/wailsapp/wails/v3/pkg/application"
	"golang.org/x/crypto/ssh"
)

// Events emitted to the frontend.
const (
	EventMessage = "lsp:message"
	EventExit    = "lsp:exit"
)

// MessageEvent carries one message from a server: its JSON text.
type MessageEvent struct {
	ID      string `json:"id"`
	Message string `json:"message"`
}

// ExitEvent reports that a server ended.
type ExitEvent struct {
	ID string `json:"id"`
	// Error says why it ended, if not by quitting on its own with status 0.
	Error string `json:"error"`
	// Code is its exit status, or -1 when it has none, as when a signal ended it. 127
	// means the shell didn't find the command.
	Code int `json:"code"`
	// Stderr is the last part of what it wrote to its error output.
	Stderr string `json:"stderr"`
}

func init() {
	application.RegisterEvent[MessageEvent](EventMessage)
	application.RegisterEvent[ExitEvent](EventExit)
}

// StartOptions says which server to start, and where.
type StartOptions struct {
	// ID is chosen by the frontend, so it can listen for messages before the server starts.
	ID string `json:"id"`
	// ConnID is "local" for this Mac, else an SSH connection's id.
	ConnID string `json:"connId"`
	// Root is the folder the server starts in: the workspace.
	Root    string   `json:"root"`
	Command string   `json:"command"`
	Args    []string `json:"args"`
	// Paths go in front of PATH, e.g. "$HOME/go/bin". Variables in them are expanded by the
	// shell of the machine the server runs on.
	Paths []string `json:"paths"`
}

// stopGrace is how long a server has to quit once asked, before it is killed.
const stopGrace = 3 * time.Second

// stderrTail is how much of a server's error output its exit event carries.
const stderrTail = 4 << 10

// whichTimeout bounds checking for a command, which runs the shell's login profile.
const whichTimeout = 20 * time.Second

// process is a running server: its pipes, a way to wait for it and one to kill it.
type process struct {
	stdin  io.WriteCloser
	stdout io.Reader
	stderr io.Reader
	wait   func() error
	kill   func()
}

// server is a process the service keeps, for the window that started it.
type server struct {
	p     *process
	owner window.Target
	// mu keeps messages written to the server whole.
	mu   sync.Mutex
	done chan struct{}
}

// Service is the Wails-bound language server service.
type Service struct {
	reg     *sshconn.Registry
	mu      sync.Mutex
	servers map[string]*server
	emit    func(to window.Target, name string, data any) // replaced in tests
	grace   time.Duration
	max     int
}

// NewService creates the language server service.
func NewService(reg *sshconn.Registry) *Service {
	return &Service{reg: reg, servers: map[string]*server{}, emit: window.Emit, grace: stopGrace, max: maxMessage}
}

// ServiceShutdown ends every server.
func (s *Service) ServiceShutdown() error {
	s.mu.Lock()
	servers := s.servers
	s.servers = map[string]*server{}
	s.mu.Unlock()
	for _, srv := range servers {
		_ = srv.p.stdin.Close()
		srv.p.kill()
	}
	return nil
}

// Start starts a server in opts.Root, through the login shell of the machine, so it is found
// in the PATH the user's profile sets. Its messages arrive in the window that asks as
// "lsp:message" events; "lsp:exit" reports its end.
func (s *Service) Start(ctx context.Context, opts StartOptions) error {
	return s.start(window.From(ctx), opts)
}

func (s *Service) start(owner window.Target, opts StartOptions) error {
	if opts.ID == "" {
		return errors.New("a language server needs an id")
	}
	if strings.TrimSpace(opts.Command) == "" {
		return errors.New("a language server needs a command")
	}
	s.mu.Lock()
	_, dup := s.servers[opts.ID]
	s.mu.Unlock()
	if dup {
		return fmt.Errorf("language server %s is already running", opts.ID)
	}
	script := startScript(opts)
	var (
		p   *process
		err error
	)
	if opts.ConnID == remotefs.LocalID {
		p, err = startLocal(script)
	} else {
		var c *sshconn.Conn
		if c, err = s.reg.Get(opts.ConnID); err == nil {
			p, err = startRemote(c, script)
		}
	}
	if err != nil {
		return fmt.Errorf("starting %s: %w", opts.Command, err)
	}
	srv := &server{p: p, owner: owner, done: make(chan struct{})}
	s.mu.Lock()
	s.servers[opts.ID] = srv
	s.mu.Unlock()
	go s.pump(opts.ID, srv)
	return nil
}

// Send writes a message, its JSON text, to a server.
func (s *Service) Send(id, message string) error {
	s.mu.Lock()
	srv, ok := s.servers[id]
	s.mu.Unlock()
	if !ok {
		return fmt.Errorf("language server %s is not running", id)
	}
	srv.mu.Lock()
	defer srv.mu.Unlock()
	_, err := srv.p.stdin.Write(frame([]byte(message)))
	return err
}

// Stop asks a server to quit by closing its input, and kills it if it is still running a
// few seconds later. The frontend sends the protocol's shutdown and exit first, when the
// server can still answer.
func (s *Service) Stop(id string) {
	s.mu.Lock()
	srv, ok := s.servers[id]
	delete(s.servers, id)
	s.mu.Unlock()
	if ok {
		s.stop(srv)
	}
}

func (s *Service) stop(srv *server) {
	_ = srv.p.stdin.Close()
	go func() {
		select {
		case <-srv.done:
		case <-time.After(s.grace):
			srv.p.kill()
		}
	}()
}

// WindowClosed stops the servers the window started. Called by the app, not the frontend.
//
//wails:ignore
func (s *Service) WindowClosed(windowID uint) {
	s.mu.Lock()
	var gone []*server
	for id, srv := range s.servers {
		if window.ID(srv.owner) == windowID {
			gone = append(gone, srv)
			delete(s.servers, id)
		}
	}
	s.mu.Unlock()
	for _, srv := range gone {
		s.stop(srv)
	}
}

// Which returns where command is on the machine of connID, looked up as Start would find it,
// or "" when it isn't there.
func (s *Service) Which(ctx context.Context, connID, command string, paths []string) (string, error) {
	if strings.TrimSpace(command) == "" {
		return "", errors.New("no command to look for")
	}
	ctx, cancel := context.WithTimeout(ctx, whichTimeout)
	defer cancel()
	var c *sshconn.Conn
	if connID != remotefs.LocalID {
		var err error
		if c, err = s.reg.Get(connID); err != nil {
			return "", err
		}
	}
	res, err := shell.Run(ctx, c, whichScript(command, paths), "")
	if err != nil || res.Code != 0 {
		return "", err
	}
	out := res.Stdout
	// The profile may print something first.
	if _, after, ok := strings.Cut(out, whichMarker+"\n"); ok {
		out = after
	}
	return strings.TrimSpace(out), nil
}

// pump passes the server's messages to its window until its output ends, then reports
// how it ended.
func (s *Service) pump(id string, srv *server) {
	p := srv.p
	errOut := &tail{max: stderrTail}
	var wg sync.WaitGroup
	wg.Go(func() { _, _ = io.Copy(errOut, p.stderr) })

	r := newReader(p.stdout, s.max)
	var bad error
	for {
		msg, err := r.next()
		if err != nil {
			if !errors.Is(err, io.EOF) {
				bad = err
				p.kill()
				_, _ = io.Copy(io.Discard, p.stdout)
			}
			break
		}
		s.emit(srv.owner, EventMessage, MessageEvent{ID: id, Message: string(msg)})
	}
	wg.Wait()
	err := p.wait()
	close(srv.done)

	s.mu.Lock()
	if s.servers[id] == srv {
		delete(s.servers, id)
	}
	s.mu.Unlock()
	_ = p.stdin.Close()

	exit := ExitEvent{ID: id, Code: exitCode(err), Stderr: errOut.String()}
	switch {
	case bad != nil:
		exit.Error = bad.Error()
	case err != nil:
		exit.Error = err.Error()
	}
	s.emit(srv.owner, EventExit, exit)
}

// exitCode is the status a process exited with: 0 for none, -1 when it has none.
func exitCode(err error) int {
	var local *exec.ExitError
	var remote *ssh.ExitError
	switch {
	case err == nil:
		return 0
	case errors.As(err, &local):
		return local.ExitCode()
	case errors.As(err, &remote) && remote.Signal() == "":
		return remote.ExitStatus()
	}
	return -1
}

const whichMarker = "__matrix_which__"

// pathPrefix is the shell code that puts paths in front of PATH.
func pathPrefix(paths []string) string {
	var words []string
	for _, p := range paths {
		if p = strings.TrimSpace(p); p != "" {
			words = append(words, expandable(p))
		}
	}
	if len(words) == 0 {
		return ""
	}
	return "PATH=" + strings.Join(words, ":") + `:"$PATH"; export PATH; `
}

// expandable quotes s as one word in which the shell still expands variables, such as
// $HOME, but runs no commands. A leading ~ stands for $HOME.
func expandable(s string) string {
	if s == "~" || strings.HasPrefix(s, "~/") {
		s = "$HOME" + s[1:]
	}
	r := strings.NewReplacer(`\`, `\\`, `"`, `\"`, "`", "\\`", "$(", `\$(`)
	return `"` + r.Replace(s) + `"`
}

// startScript is the shell code that starts the server in its folder.
func startScript(opts StartOptions) string {
	var b strings.Builder
	b.WriteString(pathPrefix(opts.Paths))
	if opts.Root != "" {
		b.WriteString("cd ")
		b.WriteString(sshconn.ShellQuote(opts.Root))
		b.WriteString(" && ")
	}
	b.WriteString("exec ")
	b.WriteString(sshconn.ShellQuote(opts.Command))
	for _, a := range opts.Args {
		b.WriteString(" ")
		b.WriteString(sshconn.ShellQuote(a))
	}
	return b.String()
}

// whichScript is the shell code that prints where command is, after a marker line.
func whichScript(command string, paths []string) string {
	return pathPrefix(paths) + "echo " + whichMarker + "; command -v " + sshconn.ShellQuote(command)
}
