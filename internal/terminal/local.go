package terminal

import (
	"io"
	"os"
	"os/exec"
	"strings"
	"sync"
	"syscall"

	"github.com/creack/pty"
)

type localSession struct {
	f       *os.File
	cmd     *exec.Cmd
	once    sync.Once
}

func (l *localSession) Write(p []byte) (int, error) { return l.f.Write(p) }

func (l *localSession) Resize(cols, rows int) error {
	return pty.Setsize(l.f, &pty.Winsize{Cols: uint16(cols), Rows: uint16(rows)})
}

func (l *localSession) Close() error {
	l.once.Do(func() {
		if l.cmd.Process != nil {
			// The shell is a session leader (Setsid), so signal its whole process group.
			_ = syscall.Kill(-l.cmd.Process.Pid, syscall.SIGHUP)
		}
		_ = l.f.Close()
	})
	return nil
}

// startLocal launches the user's login shell in a PTY.
func startLocal(opts OpenOptions) (session, io.Reader, func() error, error) {
	shell := os.Getenv("SHELL")
	if shell == "" {
		shell = "/bin/zsh"
	}
	cmd := exec.Command(shell, "-l")
	cmd.Dir = opts.Cwd
	if cmd.Dir == "" {
		cmd.Dir, _ = os.UserHomeDir()
	}
	if st, err := os.Stat(cmd.Dir); err != nil || !st.IsDir() {
		cmd.Dir, _ = os.UserHomeDir()
	}
	cmd.Env = terminalEnv(os.Environ())

	f, err := pty.StartWithSize(cmd, &pty.Winsize{Cols: uint16(opts.Cols), Rows: uint16(opts.Rows)})
	if err != nil {
		return nil, nil, nil, err
	}
	sess := &localSession{f: f, cmd: cmd}
	return sess, f, cmd.Wait, nil
}

// terminalEnv prepares the environment for an interactive shell. Apps launched from Finder
// get a minimal environment, so make sure TERM and a UTF-8 locale are set (TUIs such as
// Claude Code rely on both).
func terminalEnv(base []string) []string {
	env := make([]string, 0, len(base)+4)
	hasLang := false
	for _, kv := range base {
		k, _, _ := strings.Cut(kv, "=")
		switch k {
		case "TERM", "COLORTERM", "TERM_PROGRAM", "TERM_PROGRAM_VERSION":
			continue
		case "LANG", "LC_ALL", "LC_CTYPE":
			hasLang = true
		}
		env = append(env, kv)
	}
	env = append(env, "TERM=xterm-256color", "COLORTERM=truecolor", "TERM_PROGRAM=matrix")
	if !hasLang {
		env = append(env, "LANG=en_US.UTF-8")
	}
	return env
}
