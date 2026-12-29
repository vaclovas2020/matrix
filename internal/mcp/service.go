// Package mcp looks after matrix-cli, the MCP server that lets coding agents change the files
// of a workspace: it installs it on this Mac or on an SSH host, sets the agents there up to
// use it, and notices the changes made with it. The program itself is in cli/.
package mcp

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"path"
	"path/filepath"
	"strings"
	"time"

	"github.com/vaclovas2020/matrix/internal/remotefs"
	"github.com/vaclovas2020/matrix/internal/semver"
	"github.com/vaclovas2020/matrix/internal/shell"
	"github.com/vaclovas2020/matrix/internal/sshconn"
)

const (
	// binary is the program's name.
	binary = "matrix-cli"
	// installDir is where it is installed, below the home folder.
	installDir = ".local/bin"

	// checkTimeout is how long looking at a machine may take, and agentTimeout one of an
	// agent's commands: they start slowly, and may try the servers they have.
	checkTimeout = 20 * time.Second
	agentTimeout = time.Minute
)

// Tool is a tool matrix-cli offers to agents.
type Tool struct {
	Name        string `json:"name"`
	Title       string `json:"title"`
	Description string `json:"description"`
	// ReadOnly tools change nothing. Destructive ones can lose what was there.
	ReadOnly    bool `json:"readOnly"`
	Destructive bool `json:"destructive"`
}

// Agent is a coding agent that can use matrix-cli.
type Agent struct {
	ID   string `json:"id"`
	Name string `json:"name"`
	// Found is whether it is installed on the machine.
	Found bool `json:"found"`
}

// Status is what the MCP Tools page shows about a machine.
type Status struct {
	// Platform is the machine's system and processor, such as "Linux x86_64". Supported is
	// whether there is a matrix-cli for it.
	Platform  string `json:"platform"`
	Supported bool   `json:"supported"`
	// Path is where matrix-cli is, or would be installed.
	Path string `json:"path"`
	// Installed is whether it is there, and Version its version; Error says why it doesn't run.
	Installed bool   `json:"installed"`
	Version   string `json:"version"`
	Error     string `json:"error"`
	// Available is the version that comes with Matrix, "" when this build has none, and
	// Update is whether that is newer than the one installed.
	Available string  `json:"available"`
	Update    bool    `json:"update"`
	Tools     []Tool  `json:"tools"`
	Agents    []Agent `json:"agents"`
}

// Service is the Wails-bound service behind the MCP Tools page.
type Service struct {
	reg   *sshconn.Registry
	shell *shell.Service
	// bundle is the folder with the programs that come with Matrix, one per platform.
	bundle string
}

// NewService creates the service. It runs commands with sh.
func NewService(reg *sshconn.Registry, sh *shell.Service) *Service {
	s := &Service{reg: reg, shell: sh}
	if exe, err := os.Executable(); err == nil {
		// Matrix.app/Contents/MacOS/matrix; see build:cli in build/darwin/Taskfile.yml.
		s.bundle = filepath.Join(filepath.Dir(filepath.Dir(exe)), "Resources", binary)
	}
	return s
}

// Status looks at the machine of connID ("local" for this Mac).
func (s *Service) Status(ctx context.Context, connID string) (Status, error) {
	m, err := s.machine(ctx, connID)
	if err != nil {
		return Status{}, err
	}
	return s.status(m), nil
}

// Install puts the matrix-cli that comes with Matrix on the machine of connID, in place of
// any that is there, and checks that it runs.
func (s *Service) Install(ctx context.Context, connID string) (Status, error) {
	m, err := s.machine(ctx, connID)
	if err != nil {
		return Status{}, err
	}
	file := m.binary()
	if file == "" {
		return Status{}, fmt.Errorf("there is no %s for %s", binary, m.platform())
	}
	data, err := os.ReadFile(filepath.Join(s.bundle, file))
	if err != nil {
		return Status{}, fmt.Errorf("this build of Matrix comes without %s: %w", binary, err)
	}
	if err := remotefs.WriteExecutable(s.reg, connID, m.path(), data); err != nil {
		return Status{}, fmt.Errorf("cannot write %s: %w", m.path(), err)
	}
	st, err := s.Status(ctx, connID)
	if err == nil && st.Error != "" {
		err = fmt.Errorf("%s was installed but doesn't run: %s", binary, st.Error)
	}
	return st, err
}

// status puts together what is known about a machine.
func (s *Service) status(m machine) Status {
	st := Status{
		Platform:  m.platform(),
		Supported: m.binary() != "",
		Path:      m.path(),
		Installed: m.cli != "",
		Available: s.available(),
		Tools:     []Tool{},
		Agents:    m.agents,
	}
	if !st.Installed {
		return st
	}
	var info struct {
		Version string `json:"version"`
		Tools   []struct {
			Tool
			Annotations struct {
				ReadOnly    bool `json:"readOnlyHint"`
				Destructive bool `json:"destructiveHint"`
			} `json:"annotations"`
		} `json:"tools"`
	}
	if err := json.Unmarshal([]byte(m.cli), &info); err != nil || info.Version == "" {
		st.Error = strings.TrimSpace(m.cli)
		if st.Error == noOutput {
			st.Error = "it printed nothing"
		}
	}
	st.Version = info.Version
	// One that doesn't run has no version, and counts as older.
	st.Update = semver.Compare(st.Available, st.Version) > 0
	for _, t := range info.Tools {
		t.ReadOnly, t.Destructive = t.Annotations.ReadOnly, t.Annotations.Destructive
		st.Tools = append(st.Tools, t.Tool)
	}
	return st
}

// available is the version of the matrix-cli that comes with Matrix, or "" without one.
func (s *Service) available() string {
	v, err := os.ReadFile(filepath.Join(s.bundle, "VERSION"))
	if err != nil {
		return ""
	}
	return strings.TrimSpace(string(v))
}

// machine is what a look at a machine found.
type machine struct {
	system, arch, home string
	agents             []Agent
	// cli is what the matrix-cli installed there prints about itself, or "" without one.
	cli string
}

// noOutput stands for a matrix-cli that is there but prints nothing.
const noOutput = "-"

// machine looks at the machine of connID, with one command for all there is to know.
func (s *Service) machine(ctx context.Context, connID string) (machine, error) {
	var b strings.Builder
	b.WriteString("uname -s; uname -m; printf '%s\\n' \"$HOME\"\n")
	for _, a := range agents {
		b.WriteString(a.find())
		b.WriteString("echo \"${agent:+found}\"\n")
	}
	cli := `"$HOME/` + installDir + "/" + binary + `"`
	fmt.Fprintf(&b, "[ -e %s ] || exit 0\nout=$(%s tools --json 2>&1); printf '%%s\\n' \"${out:-%s}\"", cli, cli, noOutput)
	res, err := s.run(ctx, connID, b.String(), checkTimeout)
	if err != nil {
		return machine{}, err
	}
	lines := strings.SplitN(res.Stdout, "\n", 4+len(agents))
	if len(lines) < 4+len(agents) || !path.IsAbs(lines[2]) {
		msg := strings.TrimSpace(res.Stderr)
		if msg == "" {
			msg = "the shell there gave no usable answer"
		}
		return machine{}, errors.New(msg)
	}
	m := machine{system: lines[0], arch: lines[1], home: lines[2], cli: strings.TrimSpace(lines[3+len(agents)])}
	for i, a := range agents {
		m.agents = append(m.agents, Agent{ID: a.id, Name: a.name, Found: lines[3+i] != ""})
	}
	return m, nil
}

// path is where matrix-cli is installed on the machine.
func (m machine) path() string { return path.Join(m.home, installDir, binary) }

func (m machine) platform() string {
	system := m.system
	if system == "Darwin" {
		system = "macOS"
	}
	return system + " " + m.arch
}

// binary is the name of the bundled program for the machine, or "" if there is none.
func (m machine) binary() string {
	switch m.system + " " + m.arch {
	case "Darwin arm64", "Darwin x86_64":
		return binary + "-darwin"
	case "Linux x86_64", "Linux amd64":
		return binary + "-linux-x86_64"
	case "Linux aarch64", "Linux arm64":
		return binary + "-linux-aarch64"
	}
	return ""
}

// run runs a script with sh on the machine of connID, with the PATH of the login shell there.
func (s *Service) run(ctx context.Context, connID, script string, timeout time.Duration) (shell.Result, error) {
	return s.shell.Run(ctx, connID, shell.RunOptions{
		Command: "sh", Args: []string{"-c", script}, TimeoutMs: int(timeout.Milliseconds()),
	})
}
