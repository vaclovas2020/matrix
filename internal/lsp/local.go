package lsp

import (
	"context"
	"errors"
	"os"
	"os/exec"
	"syscall"
	"time"
)

// loginShell is the user's shell, which runs servers as a login shell: apps started from
// Finder get a minimal PATH, without the folders where tools such as gopls are.
func loginShell() string {
	if sh := os.Getenv("SHELL"); sh != "" {
		return sh
	}
	return "/bin/zsh"
}

// localCommand runs script in a login shell, in a session of its own: it has no terminal
// to stop at, and killing the session's group reaches whatever the server started.
func localCommand(ctx context.Context, script string) *exec.Cmd {
	cmd := exec.CommandContext(ctx, loginShell(), "-l", "-c", script)
	cmd.Dir, _ = os.UserHomeDir()
	cmd.SysProcAttr = &syscall.SysProcAttr{Setsid: true}
	return cmd
}

// killGroup kills the session a command started.
func killGroup(cmd *exec.Cmd) {
	if cmd.Process != nil {
		_ = syscall.Kill(-cmd.Process.Pid, syscall.SIGKILL)
	}
}

// startLocal starts a server on this Mac.
func startLocal(script string) (*process, error) {
	cmd := localCommand(context.Background(), script)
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
	return &process{stdin: stdin, stdout: stdout, stderr: stderr, wait: cmd.Wait, kill: func() { killGroup(cmd) }}, nil
}

// runLocal runs script on this Mac and returns its output, and false when it failed.
func runLocal(ctx context.Context, script string) (string, bool, error) {
	cmd := localCommand(ctx, script)
	cmd.Cancel = func() error { killGroup(cmd); return nil }
	cmd.WaitDelay = time.Second
	out, err := cmd.Output()
	var exit *exec.ExitError
	switch {
	case ctx.Err() != nil:
		return "", false, errors.New("the shell took too long to answer")
	case err == nil:
		return string(out), true, nil
	case errors.As(err, &exit):
		return string(out), false, nil
	}
	return "", false, err
}
