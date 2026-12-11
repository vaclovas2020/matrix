package git

import (
	"bytes"
	"context"
	"errors"
	"fmt"
	"os"
	"os/exec"
	"slices"
	"strings"
	"sync"
	"syscall"
	"time"

	"github.com/vaclovas2020/matrix/internal/sshconn"
	"golang.org/x/crypto/ssh"
)

// noPrompt makes git fail instead of waiting for a username or password nobody can type.
const noPrompt = "GIT_TERMINAL_PROMPT=0"

// noLocks keeps background status checks from getting in the way of git commands that are
// running at the same time, e.g. in a terminal.
const noLocks = "GIT_OPTIONAL_LOCKS=0"

// gitError is a failed git command. Its message is git's own output.
type gitError struct {
	code   int
	output string
}

func (e *gitError) Error() string {
	if e.output != "" {
		return e.output
	}
	return fmt.Sprintf("git failed with exit status %d", e.code)
}

// runner runs git with extra environment variables and returns its standard output.
// A non-zero exit is reported as *gitError.
type runner interface {
	run(ctx context.Context, env []string, stdin string, args ...string) (string, error)
}

// localRunner runs git on this Mac.
type localRunner struct{}

func (localRunner) run(ctx context.Context, env []string, stdin string, args ...string) (string, error) {
	var stdout, stderr bytes.Buffer
	// Through env, so that git itself is looked up in the login shell's PATH too.
	words := slices.Concat([]string{"PATH=" + loginPath()}, env, []string{"git"}, args)
	cmd := exec.CommandContext(ctx, "/usr/bin/env", words...)
	cmd.Stdin = strings.NewReader(stdin)
	cmd.Stdout, cmd.Stderr = &stdout, &stderr
	// A session of its own has no terminal, so ssh can't stop to ask for a passphrase there,
	// and cancelling reaches the helpers and hooks git started too.
	cmd.SysProcAttr = &syscall.SysProcAttr{Setsid: true}
	cmd.Cancel = func() error { return syscall.Kill(-cmd.Process.Pid, syscall.SIGTERM) }
	// Daemons started by git (credential cache, fsmonitor) can keep the output open.
	cmd.WaitDelay = 2 * time.Second

	err := cmd.Run()
	var exit *exec.ExitError
	switch {
	case ctx.Err() != nil:
		return "", errors.New("git took too long and was stopped")
	case err == nil, errors.Is(err, exec.ErrWaitDelay):
		return stdout.String(), nil
	case errors.As(err, &exit) && exit.ExitCode() == 127:
		return "", errors.New("git is not installed on this Mac")
	case errors.As(err, &exit):
		return "", failure(exit.ExitCode(), stdout.String(), stderr.String())
	}
	return "", err
}

// remoteRunner runs git on an SSH host.
type remoteRunner struct{ conn *sshconn.Conn }

func (r remoteRunner) run(ctx context.Context, env []string, stdin string, args ...string) (string, error) {
	s, err := r.conn.Client.NewSession()
	if err != nil {
		return "", err
	}
	defer s.Close()
	var stdout, stderr bytes.Buffer
	s.Stdin = strings.NewReader(stdin)
	s.Stdout, s.Stderr = &stdout, &stderr

	words := []string{"env"}
	for _, w := range slices.Concat(env, []string{"git"}, args) {
		words = append(words, sshconn.ShellQuote(w))
	}
	done := make(chan error, 1)
	go func() { done <- s.Run(strings.Join(words, " ")) }()
	select {
	case <-ctx.Done():
		_ = s.Signal(ssh.SIGTERM)
		return "", errors.New("git took too long and was stopped")
	case err = <-done:
	}
	var exit *ssh.ExitError
	switch {
	case err == nil:
		return stdout.String(), nil
	case errors.As(err, &exit) && exit.ExitStatus() == 127:
		return "", errors.New("git is not installed on the remote host")
	case errors.As(err, &exit):
		return "", failure(exit.ExitStatus(), stdout.String(), stderr.String())
	}
	return "", err
}

// failure keeps both streams: hooks and "nothing to commit" report on standard output.
func failure(code int, stdout, stderr string) error {
	out := strings.TrimSpace(strings.TrimSpace(stdout) + "\n" + strings.TrimSpace(stderr))
	return &gitError{code: code, output: out}
}

const pathMarker = "__matrix_path__"

// loginPath returns the PATH of the user's login shell. Apps launched from Finder get a
// minimal one, without the Homebrew tools that hooks and credential helpers often need.
var loginPath = sync.OnceValue(func() string {
	shell := os.Getenv("SHELL")
	if shell == "" {
		shell = "/bin/zsh"
	}
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	cmd := exec.CommandContext(ctx, shell, "-l", "-c", "echo "+pathMarker+"; /usr/bin/printenv PATH")
	cmd.SysProcAttr = &syscall.SysProcAttr{Setsid: true}
	cmd.WaitDelay = time.Second
	out, _ := cmd.Output()
	// The shell's startup files may print something first.
	if _, after, ok := strings.Cut(string(out), pathMarker+"\n"); ok {
		if p, _, _ := strings.Cut(after, "\n"); p != "" {
			return p
		}
	}
	return os.Getenv("PATH") + ":/opt/homebrew/bin:/usr/local/bin"
})
