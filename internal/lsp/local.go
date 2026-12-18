package lsp

import (
	"context"

	"github.com/vaclovas2020/matrix/internal/shell"
)

// startLocal starts a server on this Mac, in a login shell of its own session: killing the
// session's group reaches whatever the server started.
func startLocal(script string) (*process, error) {
	cmd := shell.LocalCommand(context.Background(), script)
	stdin, err := cmd.StdinPipe()
	if err != nil {
		return nil, err
	}
	stdout, err := cmd.StdoutPipe()
	if err != nil {
		return nil, err
	}
	stderr, err := cmd.StderrPipe()
	if err != nil {
		return nil, err
	}
	if err := cmd.Start(); err != nil {
		return nil, err
	}
	return &process{stdin: stdin, stdout: stdout, stderr: stderr, wait: cmd.Wait, kill: func() { shell.KillGroup(cmd) }}, nil
}
