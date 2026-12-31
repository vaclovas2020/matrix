package mcp

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"regexp"
	"strings"

	"github.com/vaclovas2020/matrix/internal/sshconn"
)

// serverName is what the agents know matrix-cli as.
const serverName = "matrix"

// agent is a coding agent that can use matrix-cli.
type agent struct {
	id, name string
	// command is what runs it, and paths are where else it may be, as words for the shell: the
	// login shell's PATH can lack these. They are the same as in the frontend's
	// src/plugins/*/sessions.ts.
	command string
	paths   []string
	// scope are the arguments of its "mcp add" and "mcp remove" for the user's own settings,
	// which apply in every folder.
	scope []string
	// settings is what the path of its own user settings ends in, for an agent that reads
	// those of other agents too and says where it has a server from.
	settings string
	// inspect is whether "inspect --json" says which servers it has, for an agent without an
	// "mcp get".
	inspect bool
}

var agents = []agent{{
	id: "claude-code", name: "Claude Code", command: "claude",
	paths: []string{`"$HOME/.local/bin/claude"`, `"$HOME/.claude/local/claude"`, "/opt/homebrew/bin/claude", "/usr/local/bin/claude"},
	scope: []string{"--scope", "user"},
}, {
	id: "codex", name: "Codex", command: "codex",
	paths: []string{
		`"$HOME/.local/bin/codex"`, "/opt/homebrew/bin/codex", "/usr/local/bin/codex",
		`"$HOME/.npm-global/bin/codex"`, `"$HOME"/.nvm/versions/node/*/bin/codex`, `"$HOME/.bun/bin/codex"`,
	},
}, {
	id: "devin", name: "Devin", command: "devin",
	paths: []string{`"$HOME/.local/bin/devin"`, "/opt/homebrew/bin/devin", "/usr/local/bin/devin"},
	scope: []string{"--scope", "user"},
	// It also has the servers in Claude Code's ~/.claude.json.
	settings: "/devin/mcp_config.json",
}, {
	id: "grok", name: "Grok", command: "grok",
	paths:   []string{`"$HOME/.local/bin/grok"`, `"$HOME/.grok/bin/grok"`, "/opt/homebrew/bin/grok", "/usr/local/bin/grok"},
	scope:   []string{"--scope", "user"},
	inspect: true,
}}

func agentByID(id string) (agent, error) {
	for _, a := range agents {
		if a.id == id {
			return a, nil
		}
	}
	return agent{}, fmt.Errorf("there is no agent %q", id)
}

// find is shell code that sets $agent to what runs the agent, or to nothing.
func (a agent) find() string {
	return "agent=$(command -v " + a.command + " || for p in " + strings.Join(a.paths, " ") +
		`; do [ -x "$p" ] && { echo "$p"; break; }; done)` + "\n"
}

// notFound is the status of a script whose agent isn't there. Shells use 127 for this too.
const notFound = 127

// run is shell code that runs one of the agent's commands.
func (a agent) run(args ...string) string {
	var b strings.Builder
	b.WriteString(a.find())
	fmt.Fprintf(&b, "[ -n \"$agent\" ] || exit %d\n", notFound)
	b.WriteString(`exec "$agent"`)
	for _, arg := range args {
		b.WriteString(" ")
		b.WriteString(sshconn.ShellQuote(arg))
	}
	return b.String()
}

// AgentState is whether an agent is set up to use matrix-cli.
type AgentState string

const (
	// AgentAdded means the agent runs matrix-cli.
	AgentAdded AgentState = "added"
	// AgentAbsent means it has no server of matrix-cli's name.
	AgentAbsent AgentState = "absent"
	// AgentOther means it has another server of that name, which Matrix leaves alone.
	AgentOther AgentState = "other"
	// AgentShared means the agent runs matrix-cli because it reads the settings of another
	// agent, where matrix-cli was added. It can only be removed there.
	AgentShared AgentState = "shared"
)

// AgentStatus is whether an agent uses matrix-cli.
type AgentStatus struct {
	State AgentState `json:"state"`
	// Source is the settings file of another agent that a shared matrix-cli comes from.
	Source string `json:"source"`
}

// sourceLine is where an agent says which file it has a server from.
var sourceLine = regexp.MustCompile(`(?m)^\s*Source\s+(\S.*?)\s*$`)

// status reads what the agent says about the server it has under matrix-cli's name.
func (a agent) status(out string) AgentStatus {
	if !strings.Contains(out, binary) {
		return AgentStatus{State: AgentOther}
	}
	if m := sourceLine.FindStringSubmatch(out); a.settings != "" && m != nil && !strings.HasSuffix(m[1], a.settings) {
		return AgentStatus{State: AgentShared, Source: m[1]}
	}
	return AgentStatus{State: AgentAdded}
}

// inspected reads what "inspect --json" says about the server the agent has under
// matrix-cli's name.
func (a agent) inspected(out string) (AgentStatus, error) {
	var report struct {
		Servers []struct {
			Name   string `json:"name"`
			Target string `json:"target"`
			// Disabled is set for a server in the settings of another agent when it doesn't
			// read those.
			Disabled bool `json:"disabled"`
			Source   struct {
				Type string `json:"type"`
				Path string `json:"path"`
			} `json:"source"`
		} `json:"mcpServers"`
	}
	if err := json.Unmarshal([]byte(out), &report); err != nil {
		return AgentStatus{}, fmt.Errorf("cannot read the settings of %s: %w", a.name, err)
	}
	for _, srv := range report.Servers {
		switch {
		case srv.Name != serverName || srv.Disabled:
			continue
		case !strings.Contains(srv.Target, binary):
			return AgentStatus{State: AgentOther}, nil
		case srv.Source.Type != "configToml":
			return AgentStatus{State: AgentShared, Source: srv.Source.Path}, nil
		}
		return AgentStatus{State: AgentAdded}, nil
	}
	return AgentStatus{State: AgentAbsent}, nil
}

// AgentStatus says whether an agent on the machine of connID is set up to use matrix-cli. It
// asks the agent itself, which can take seconds.
func (s *Service) AgentStatus(ctx context.Context, connID, agentID string) (AgentStatus, error) {
	a, err := agentByID(agentID)
	if err != nil {
		return AgentStatus{}, err
	}
	command := a.run("mcp", "get", serverName)
	if a.inspect {
		command = a.run("inspect", "--json")
	}
	res, err := s.run(ctx, connID, command, agentTimeout)
	if err != nil {
		return AgentStatus{}, err
	}
	switch {
	case res.Code == 0 && a.inspect:
		return a.inspected(res.Stdout)
	case res.Code == 0:
		return a.status(res.Stdout + res.Stderr), nil
	case res.Code == 1 && !a.inspect:
		return AgentStatus{State: AgentAbsent}, nil
	}
	return AgentStatus{}, a.failure(res.Code, res.Stdout, res.Stderr)
}

// SetAgent adds matrix-cli to an agent's user settings on the machine of connID, or removes it.
func (s *Service) SetAgent(ctx context.Context, connID, agentID string, on bool) error {
	a, err := agentByID(agentID)
	if err != nil {
		return err
	}
	st, err := s.AgentStatus(ctx, connID, agentID)
	if err != nil {
		return err
	}
	switch {
	case st.State == AgentShared && !on:
		return fmt.Errorf("%s has it from %s, so it can only be removed there", a.name, st.Source)
	case st.State == AgentOther:
		return fmt.Errorf("%s has another MCP server named %s", a.name, serverName)
	case on == (st.State == AgentAdded || st.State == AgentShared):
		return nil
	}
	args := append([]string{"mcp", "remove"}, a.scope...)
	args = append(args, serverName)
	if on {
		m, err := s.machine(ctx, connID)
		if err != nil {
			return err
		}
		if m.cli == "" {
			return fmt.Errorf("%s isn't installed", binary)
		}
		// By its full path, as ~/.local/bin may not be on the agent's PATH.
		args = append([]string{"mcp", "add"}, a.scope...)
		args = append(args, serverName, "--", m.path(), "mcp")
	}
	res, err := s.run(ctx, connID, a.run(args...), agentTimeout)
	if err != nil {
		return err
	}
	if res.Code != 0 {
		return a.failure(res.Code, res.Stdout, res.Stderr)
	}
	return nil
}

// failure is the error for one of the agent's commands that failed.
func (a agent) failure(code int, stdout, stderr string) error {
	if msg := strings.TrimSpace(stderr); msg != "" {
		return errors.New(msg)
	}
	if msg := strings.TrimSpace(stdout); msg != "" {
		return errors.New(msg)
	}
	if code == notFound {
		return fmt.Errorf("%s isn't installed", a.name)
	}
	return fmt.Errorf("%s ended with status %d", a.command, code)
}
