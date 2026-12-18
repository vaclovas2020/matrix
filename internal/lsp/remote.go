package lsp

import (
	"bytes"
	"context"
	"errors"

	"github.com/vaclovas2020/matrix/internal/sshconn"
	"golang.org/x/crypto/ssh"
)

// remoteCommand is the command that runs script in the user's login shell on an SSH host,
// so it gets the PATH their profile sets, as on this Mac.
func remoteCommand(script string) string {
	return `exec "${SHELL:-/bin/sh}" -l -c ` + sshconn.ShellQuote(script)
}

// startRemote starts a server on an SSH host, in a session without a terminal: servers talk
// over plain input and output.
func startRemote(c *sshconn.Conn, script string) (*process, error) {
	s, err := c.Client.NewSession()
	if err != nil {
		return nil, err
	}
	fail := func(err error) (*process, error) {
		_ = s.Close()
		return nil, err
	}
	stdin, err := s.StdinPipe()
	if err != nil {
		return fail(err)
	}
	stdout, err := s.StdoutPipe()
	if err != nil {
		return fail(err)
	}
	stderr, err := s.StderrPipe()
	if err != nil {
		return fail(err)
	}
	if err := s.Start(remoteCommand(script)); err != nil {
		return fail(err)
	}
	kill := func() {
		_ = s.Signal(ssh.SIGKILL)
		_ = s.Close()
	}
	return &process{stdin: stdin, stdout: stdout, stderr: stderr, wait: s.Wait, kill: kill}, nil
}

// runRemote runs script on an SSH host and returns its output, and false when it failed.
func runRemote(ctx context.Context, c *sshconn.Conn, script string) (string, bool, error) {
	s, err := c.Client.NewSession()
	if err != nil {
		return "", false, err
	}
	defer s.Close()
	var out bytes.Buffer
	s.Stdout = &out
	done := make(chan error, 1)
	go func() { done <- s.Run(remoteCommand(script)) }()
	select {
	case <-ctx.Done():
		_ = s.Signal(ssh.SIGKILL)
		return "", false, errors.New("the host took too long to answer")
	case err = <-done:
	}
	var exit *ssh.ExitError
	switch {
	case err == nil:
		return out.String(), true, nil
	case errors.As(err, &exit):
		return out.String(), false, nil
	}
	return "", false, err
}
