// Package lsp runs language servers for the editor, on this Mac or on an SSH host, and
// passes their messages to the window that started them. The frontend speaks the Language
// Server Protocol itself: Go only starts the servers and splits their output into messages.
package lsp

import (
	"context"
	"errors"
	"fmt"
	"io"
	"maps"
	"os/exec"
	"slices"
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
	// Docker, when set, runs Command in a container of Docker on that machine rather than
	// on the machine itself.
	Docker *DockerOptions `json:"docker,omitempty"`
}

// DockerOptions says how to run a server in Docker. The container gets the workspace at
// its own path, so the files' addresses are the same in it as outside, and it is removed
// when the server ends.
type DockerOptions struct {
	// Image has the server in it, e.g. "matrix-lsp/gopls".
	Image string `json:"image"`
	// Volumes are mounted too, as docker run's -v takes them, e.g. "matrix-go-mod:/go/pkg/mod".
	Volumes []string `json:"volumes"`
	// Env is set in the container.
	Env map[string]string `json:"env"`
}

// stopGrace is how long a server has to quit once asked, before it is killed.
const stopGrace = 3 * time.Second

// stderrTail is how much of a server's error output its exit event carries.
const stderrTail = 4 << 10

// whichTimeout bounds checking for a command, which runs the shell's login profile.
const whichTimeout = 20 * time.Second

// removeTimeout bounds removing the container of a server that was killed.
const removeTimeout = 10 * time.Second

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
	if opts.Docker != nil {
		image := strings.TrimSpace(opts.Docker.Image)
		if image == "" || strings.HasPrefix(image, "-") {
			return fmt.Errorf("a language server in Docker needs an image, not %q", opts.Docker.Image)
		}
		script = dockerScript(opts)
	}
	c, err := s.conn(opts.ConnID)
	var p *process
	if err == nil {
		if c == nil {
			p, err = startLocal(script)
		} else {
			p, err = startRemote(c, script)
		}
	}
	if err != nil {
		return fmt.Errorf("starting %s: %w", opts.Command, err)
	}
	if opts.Docker != nil {
		p.kill = alsoRemove(p.kill, c, containerName(opts.ID), opts.Paths)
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
	c, err := s.conn(connID)
	if err != nil {
		return "", err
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

// HasImage reports whether Docker or Podman is on the machine of connID, running, and has
// image, so a server can start in it.
func (s *Service) HasImage(ctx context.Context, connID, image string, paths []string) (bool, error) {
	if strings.TrimSpace(image) == "" {
		return false, errors.New("no image to look for")
	}
	ctx, cancel := context.WithTimeout(ctx, whichTimeout)
	defer cancel()
	c, err := s.conn(connID)
	if err != nil {
		return false, err
	}
	res, err := shell.Run(ctx, c, pathPrefix(paths)+engineCheck(image)+"exit 0", "")
	if err != nil {
		return false, err
	}
	return res.Code == 0, nil
}

// conn is the SSH connection of connID, or nil for this Mac.
func (s *Service) conn(connID string) (*sshconn.Conn, error) {
	if connID == remotefs.LocalID {
		return nil, nil
	}
	return s.reg.Get(connID)
}

// alsoRemove makes kill also remove the server's container: killing the docker or podman
// command that runs it may leave it running.
func alsoRemove(kill func(), c *sshconn.Conn, name string, paths []string) func() {
	return func() {
		kill()
		ctx, cancel := context.WithTimeout(context.Background(), removeTimeout)
		defer cancel()
		_, _ = shell.Run(ctx, c, pathPrefix(paths)+removeScript(name), "")
	}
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

// containerName is the name of the container a server runs in: its id, with what Docker
// doesn't allow in a name left out.
func containerName(id string) string {
	return "matrix-lsp-" + strings.Map(func(r rune) rune {
		if r >= 'a' && r <= 'z' || r >= 'A' && r <= 'Z' || r >= '0' && r <= '9' || r == '_' || r == '.' || r == '-' {
			return r
		}
		return -1
	}, id)
}

// engines are the commands that run containers, in the order they are tried. Podman takes
// the same arguments as Docker.
var engines = []string{"docker", "podman"}

// engineCheck is the shell code that sets $engine to the first of the engines that is there,
// running, and has the image, or exits with 127, as for a missing command, when none is.
func engineCheck(image string) string {
	return "engine=; for e in " + strings.Join(engines, " ") + `; do if command -v "$e" >/dev/null 2>&1 && "$e" image inspect ` +
		sshconn.ShellQuote(image) + ` >/dev/null 2>&1; then engine=$e; break; fi; done; [ -n "$engine" ] || exit 127; `
}

// removeScript is the shell code that removes a container from every engine that is there.
func removeScript(name string) string {
	return "for e in " + strings.Join(engines, " ") + `; do command -v "$e" >/dev/null 2>&1 && "$e" rm -f ` + sshconn.ShellQuote(name) + " >/dev/null 2>&1; done; exit 0"
}

// dockerScript is the shell code that starts the server in a container of Docker or Podman,
// with the workspace mounted at its own path and the container's folder set to it. SELinux,
// as on Fedora, would keep the container from reading the workspace, so its labels are off
// for the container; elsewhere that changes nothing.
func dockerScript(opts StartOptions) string {
	d := opts.Docker
	var b strings.Builder
	b.WriteString(pathPrefix(opts.Paths))
	b.WriteString(engineCheck(d.Image))
	b.WriteString(`exec "$engine" run --rm -i --init --security-opt label=disable --name `)
	b.WriteString(sshconn.ShellQuote(containerName(opts.ID)))
	word := func(flag, value string) {
		b.WriteString(" ")
		b.WriteString(flag)
		b.WriteString(" ")
		b.WriteString(sshconn.ShellQuote(value))
	}
	if opts.Root != "" {
		word("-v", opts.Root+":"+opts.Root)
		word("-w", opts.Root)
	}
	for _, v := range d.Volumes {
		if v = strings.TrimSpace(v); v != "" {
			word("-v", v)
		}
	}
	for _, k := range slices.Sorted(maps.Keys(d.Env)) {
		word("-e", k+"="+d.Env[k])
	}
	b.WriteString(" ")
	b.WriteString(sshconn.ShellQuote(d.Image))
	b.WriteString(" ")
	b.WriteString(sshconn.ShellQuote(opts.Command))
	for _, a := range opts.Args {
		b.WriteString(" ")
		b.WriteString(sshconn.ShellQuote(a))
	}
	return b.String()
}
