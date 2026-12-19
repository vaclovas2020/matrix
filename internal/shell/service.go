package shell

import (
	"context"
	"errors"
	"fmt"
	"strings"
	"time"

	"github.com/vaclovas2020/matrix/internal/remotefs"
	"github.com/vaclovas2020/matrix/internal/sshconn"
)

const (
	// defaultTimeout is how long a command may run when RunOptions doesn't say.
	defaultTimeout = time.Minute
	// maxTimeout is the longest a command may run.
	maxTimeout = 10 * time.Minute
)

// marker is printed before the command runs, on both streams: what a login profile prints
// comes before it, and is left out of the result.
const marker = "__matrix_exec__"

// RunOptions says which command to run, and how.
type RunOptions struct {
	Command string   `json:"command"`
	Args    []string `json:"args"`
	// Dir is the folder it runs in; the home folder when empty.
	Dir string `json:"dir"`
	// Stdin is its input.
	Stdin string `json:"stdin"`
	// TimeoutMs is how long it may run before it is stopped: a minute when 0, at most ten.
	TimeoutMs int `json:"timeoutMs"`
}

// Service is the Wails-bound service that runs commands for plugins.
type Service struct {
	reg *sshconn.Registry
}

// NewService creates the command service.
func NewService(reg *sshconn.Registry) *Service {
	return &Service{reg: reg}
}

// Run runs a command on the machine of connID ("local" for this Mac), through the login
// shell there, and returns what it wrote and its exit status. A command that fails, or that
// isn't found (status 127), is no error; one that can't be started or runs too long is.
func (s *Service) Run(ctx context.Context, connID string, opts RunOptions) (Result, error) {
	if strings.TrimSpace(opts.Command) == "" {
		return Result{}, errors.New("no command to run")
	}
	var conn *sshconn.Conn
	if connID != remotefs.LocalID {
		c, err := s.reg.Get(connID)
		if err != nil {
			return Result{}, err
		}
		conn = c
	}
	ctx, cancel := context.WithTimeout(ctx, timeout(opts.TimeoutMs))
	defer cancel()
	res, err := Run(ctx, conn, script(opts), opts.Stdin)
	if err != nil {
		if ctx.Err() != nil {
			return Result{}, fmt.Errorf("%s took too long and was stopped", opts.Command)
		}
		return Result{}, err
	}
	res.Stdout = afterMarker(res.Stdout)
	res.Stderr = afterMarker(res.Stderr)
	return res, nil
}

func timeout(ms int) time.Duration {
	d := time.Duration(ms) * time.Millisecond
	switch {
	case d <= 0:
		return defaultTimeout
	case d > maxTimeout:
		return maxTimeout
	}
	return d
}

// script is the shell code that runs the command in its folder, after the markers.
func script(opts RunOptions) string {
	var b strings.Builder
	b.WriteString("echo " + marker + "; echo " + marker + " >&2; ")
	if opts.Dir != "" {
		b.WriteString("cd ")
		b.WriteString(sshconn.ShellQuote(opts.Dir))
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

// afterMarker is what comes after the marker line, or all of out when it has none.
func afterMarker(out string) string {
	if _, after, ok := strings.Cut(out, marker+"\n"); ok {
		return after
	}
	return out
}
