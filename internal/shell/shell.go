// Package shell runs commands through the user's login shell, on this Mac or on an SSH host,
// so that they find the tools the user's profile puts in PATH. Language servers start this
// way, and plugins run commands with it (Service.Run).
package shell

import (
	"bytes"
	"context"
	"errors"
	"os"
	"os/exec"
	"strings"
	"syscall"
	"time"

	"github.com/vaclovas2020/matrix/internal/sshconn"
	"golang.org/x/crypto/ssh"
)

// maxOutput is the most of each output stream Run keeps. The rest is left out.
const maxOutput = 16 << 20

// Result is how a command ended and what it wrote.
type Result struct {
	Stdout string `json:"stdout"`
	Stderr string `json:"stderr"`
	// Code is the exit status, or -1 when there is none, as when a signal ended it. 127
	// means the shell didn't find the command.
	Code int `json:"code"`
}

// LoginShell is the user's shell. Apps started from Finder get a minimal PATH, without the
// folders where tools such as gopls or docker are; a login shell sets the user's own.
func LoginShell() string {
	if sh := os.Getenv("SHELL"); sh != "" {
		return sh
	}
	return "/bin/zsh"
}

// LocalCommand runs script in a login shell in the home folder, in a session of its own: it
// has no terminal to stop at, and killing the session's group reaches whatever it started.
func LocalCommand(ctx context.Context, script string) *exec.Cmd {
	cmd := exec.CommandContext(ctx, LoginShell(), "-l", "-c", script)
	cmd.Dir, _ = os.UserHomeDir()
	cmd.SysProcAttr = &syscall.SysProcAttr{Setsid: true}
	return cmd
}

// KillGroup kills the session a command started.
func KillGroup(cmd *exec.Cmd) {
	if cmd.Process != nil {
		_ = syscall.Kill(-cmd.Process.Pid, syscall.SIGKILL)
	}
}

// RemoteCommand is the command that runs script in the user's login shell on an SSH host,
// so it gets the PATH their profile sets, as on this Mac.
func RemoteCommand(script string) string {
	return `exec "${SHELL:-/bin/sh}" -l -c ` + sshconn.ShellQuote(script)
}

// Run runs script in a login shell on conn's host, or on this Mac when conn is nil, with
// stdin as its input. A command that fails is no error: its status is in the result. The
// error says why it couldn't run, or that ctx ended first, which kills it.
func Run(ctx context.Context, conn *sshconn.Conn, script, stdin string) (Result, error) {
	if conn == nil {
		return runLocal(ctx, script, stdin)
	}
	return runRemote(ctx, conn, script, stdin)
}

func runLocal(ctx context.Context, script, stdin string) (Result, error) {
	cmd := LocalCommand(ctx, script)
	cmd.Cancel = func() error { KillGroup(cmd); return nil }
	// Something the command started in the background may keep the output open.
	cmd.WaitDelay = time.Second
	var stdout, stderr capped
	cmd.Stdin = strings.NewReader(stdin)
	cmd.Stdout, cmd.Stderr = &stdout, &stderr
	err := cmd.Run()
	var exit *exec.ExitError
	switch {
	case ctx.Err() != nil:
		return Result{}, errors.New("the shell took too long to answer")
	case err == nil, errors.Is(err, exec.ErrWaitDelay):
		return Result{Stdout: stdout.String(), Stderr: stderr.String(), Code: cmd.ProcessState.ExitCode()}, nil
	case errors.As(err, &exit):
		return Result{Stdout: stdout.String(), Stderr: stderr.String(), Code: exit.ExitCode()}, nil
	}
	return Result{}, err
}

func runRemote(ctx context.Context, c *sshconn.Conn, script, stdin string) (Result, error) {
	s, err := c.Client.NewSession()
	if err != nil {
		return Result{}, err
	}
	defer s.Close()
	var stdout, stderr capped
	s.Stdin = strings.NewReader(stdin)
	s.Stdout, s.Stderr = &stdout, &stderr
	done := make(chan error, 1)
	go func() { done <- s.Run(RemoteCommand(script)) }()
	select {
	case <-ctx.Done():
		_ = s.Signal(ssh.SIGKILL)
		return Result{}, errors.New("the host took too long to answer")
	case err = <-done:
	}
	var exit *ssh.ExitError
	switch {
	case err == nil:
		return Result{Stdout: stdout.String(), Stderr: stderr.String()}, nil
	case errors.As(err, &exit):
		return Result{Stdout: stdout.String(), Stderr: stderr.String(), Code: exit.ExitStatus()}, nil
	}
	return Result{}, err
}

// capped keeps the first maxOutput bytes written to it, and drops the rest.
type capped struct{ bytes.Buffer }

func (c *capped) Write(p []byte) (int, error) {
	if room := maxOutput - c.Len(); room > 0 {
		c.Buffer.Write(p[:min(len(p), room)])
	}
	return len(p), nil
}
