package lsp

import (
	"github.com/vaclovas2020/matrix/internal/shell"
	"github.com/vaclovas2020/matrix/internal/sshconn"
	"golang.org/x/crypto/ssh"
)

// startRemote starts a server on an SSH host, in a login shell in a session without a
// terminal: servers talk over plain input and output.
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
	if err := s.Start(shell.RemoteCommand(script)); err != nil {
		return fail(err)
	}
	kill := func() {
		_ = s.Signal(ssh.SIGKILL)
		_ = s.Close()
	}
	return &process{stdin: stdin, stdout: stdout, stderr: stderr, wait: s.Wait, kill: kill}, nil
}
