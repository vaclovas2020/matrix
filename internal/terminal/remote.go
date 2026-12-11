package terminal

import (
	"io"
	"sync"

	"github.com/vaclovas2020/matrix/internal/sshconn"
	"golang.org/x/crypto/ssh"
)

type remoteSession struct {
	s     *ssh.Session
	stdin io.WriteCloser
	once  sync.Once
}

func (r *remoteSession) Write(p []byte) (int, error) { return r.stdin.Write(p) }

func (r *remoteSession) Resize(cols, rows int) error { return r.s.WindowChange(rows, cols) }

func (r *remoteSession) Close() error {
	r.once.Do(func() {
		_ = r.s.Signal(ssh.SIGHUP)
		_ = r.s.Close()
	})
	return nil
}

// startRemote opens an interactive login shell on the SSH host, starting in opts.Cwd.
func startRemote(c *sshconn.Conn, opts OpenOptions) (session, io.Reader, func() error, error) {
	s, err := c.Client.NewSession()
	if err != nil {
		return nil, nil, nil, err
	}
	modes := ssh.TerminalModes{
		ssh.ECHO:          1,
		ssh.TTY_OP_ISPEED: 14400,
		ssh.TTY_OP_OSPEED: 14400,
		ssh.IUTF8:         1,
	}
	if err := s.RequestPty("xterm-256color", opts.Rows, opts.Cols, modes); err != nil {
		s.Close()
		return nil, nil, nil, err
	}
	// Most sshd configs only AcceptEnv LANG/LC_*; failures here are harmless.
	_ = s.Setenv("COLORTERM", "truecolor")
	_ = s.Setenv("TERM_PROGRAM", "matrix")

	stdin, err := s.StdinPipe()
	if err != nil {
		s.Close()
		return nil, nil, nil, err
	}
	stdout, err := s.StdoutPipe()
	if err != nil {
		s.Close()
		return nil, nil, nil, err
	}
	s.Stderr = nil // with a PTY, stderr is merged into stdout

	if opts.Cwd != "" {
		// exec replaces the wrapper so the login shell owns the session.
		cmd := "cd " + sshconn.ShellQuote(opts.Cwd) + ` 2>/dev/null; COLORTERM=truecolor exec "${SHELL:-/bin/sh}" -l`
		err = s.Start(cmd)
	} else {
		err = s.Shell()
	}
	if err != nil {
		s.Close()
		return nil, nil, nil, err
	}
	return &remoteSession{s: s, stdin: stdin}, stdout, s.Wait, nil
}
