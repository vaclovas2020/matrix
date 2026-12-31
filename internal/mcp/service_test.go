package mcp

import (
	"context"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/vaclovas2020/matrix/internal/shell"
	"github.com/vaclovas2020/matrix/internal/sshconn"
	"github.com/vaclovas2020/matrix/internal/testsshd"
	"golang.org/x/crypto/ssh/knownhosts"
)

// fakeAgent stands in for claude, codex, devin and grok: it keeps the command it was given to
// run as "matrix" in a file, and the arguments of its commands in another. Like grok, it can
// also say which servers it has as JSON.
const fakeAgent = `#!/bin/sh
name=$(basename "$0")
echo "$*" >> "$HOME/$name.log"
[ -e "$HOME/$name.fails" ] && { cat "$HOME/$name.fails" >&2; exit 2; }
case "$2" in
--json)
  [ -e "$HOME/$name.json" ] && { cat "$HOME/$name.json"; exit; }
  [ -e "$HOME/$name.server" ] || { echo '{"mcpServers":[]}'; exit; }
  read -r _ target _ < "$HOME/$name.server"
  echo '{"mcpServers":[{"name":"matrix","target":"'"$target"'","source":{"type":"configToml","path":"/.grok/config.toml"}}]}' ;;
get) cat "$HOME/$name.server" 2>/dev/null || { echo "No MCP server named matrix" >&2; exit 1; } ;;
add) while [ "$1" != -- ]; do shift; done; shift; echo "Command: $*" > "$HOME/$name.server" ;;
remove) rm "$HOME/$name.server" ;;
esac
`

// fakeCLI stands in for matrix-cli of a version.
func fakeCLI(version string) string {
	return `#!/bin/sh
[ "$*" = "tools --json" ] || exit 2
cat <<'END'
{"version":"` + version + `","tools":[
{"name":"read_file","title":"Read","description":"Reads","inputSchema":{},"annotations":{"readOnlyHint":true,"destructiveHint":false}},
{"name":"delete_path","title":"Delete","description":"Deletes","inputSchema":{},"annotations":{"readOnlyHint":false,"destructiveHint":true}}]}
END
`
}

func write(t *testing.T, p, content string, mode os.FileMode) {
	t.Helper()
	if err := os.MkdirAll(filepath.Dir(p), 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(p, []byte(content), mode); err != nil {
		t.Fatal(err)
	}
}

// setup makes a home folder with the fake agents on its PATH, which has none of the real
// ones, and a service whose bundle has matrix-cli 1.2.0.
func setup(t *testing.T) (*Service, *sshconn.Registry, string) {
	t.Helper()
	home, err := filepath.EvalSymlinks(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	t.Setenv("HOME", home)
	t.Setenv("SHELL", "/bin/sh")
	write(t, filepath.Join(home, ".profile"), "echo welcome\nPATH=\"$HOME/bin:/usr/bin:/bin\"\n", 0o644)
	for _, a := range agents {
		write(t, filepath.Join(home, "bin", a.command), fakeAgent, 0o755)
	}
	reg := sshconn.NewRegistry()
	s := NewService(reg, shell.NewService(reg))
	s.bundle = t.TempDir()
	write(t, filepath.Join(s.bundle, "VERSION"), "1.2.0\n", 0o644)
	for _, name := range []string{"matrix-cli-darwin", "matrix-cli-linux-x86_64", "matrix-cli-linux-aarch64"} {
		write(t, filepath.Join(s.bundle, name), fakeCLI("1.2.0"), 0o644)
	}
	return s, reg, home
}

// connect opens an SSH connection to a test server, whose user has the same home folder.
func connect(t *testing.T, reg *sshconn.Registry, home string) string {
	t.Helper()
	t.Setenv("SSH_AUTH_SOCK", "")
	// SFTP starts in the server's own folder.
	t.Chdir(home)
	srv := testsshd.Start(t, "alice", "pw")
	line := knownhosts.Line([]string{knownhosts.Normalize(srv.Addr)}, srv.HostKey)
	write(t, filepath.Join(home, ".ssh", "known_hosts"), line+"\n", 0o600)
	ssh := sshconn.NewService(reg)
	t.Cleanup(func() { _ = ssh.ServiceShutdown() })
	res := ssh.Connect(context.Background(), sshconn.ConnectRequest{Host: "127.0.0.1", Port: srv.Port, User: "alice", Password: "pw"})
	if res.Connection == nil {
		t.Fatalf("connect: %+v", res)
	}
	return res.Connection.ID
}

// onBoth runs a test on this Mac and over SSH.
func onBoth(t *testing.T, test func(t *testing.T, s *Service, connID, home string)) {
	t.Run("local", func(t *testing.T) {
		s, _, home := setup(t)
		test(t, s, "local", home)
	})
	t.Run("remote", func(t *testing.T) {
		s, reg, home := setup(t)
		test(t, s, connect(t, reg, home), home)
	})
}

func TestInstall(t *testing.T) {
	onBoth(t, func(t *testing.T, s *Service, connID, home string) {
		ctx := context.Background()
		cli := filepath.Join(home, ".local/bin/matrix-cli")
		st, err := s.Status(ctx, connID)
		if err != nil {
			t.Fatal(err)
		}
		if !st.Supported || st.Installed || st.Update || st.Available != "1.2.0" || st.Path != cli || st.Platform == "" || len(st.Tools) != 0 {
			t.Fatalf("before: %+v", st)
		}
		if len(st.Agents) != 4 || st.Agents[0] != (Agent{ID: "claude-code", Name: "Claude Code", Found: true}) {
			t.Fatalf("agents: %+v", st.Agents)
		}

		// An older one is replaced, also where it is a link to elsewhere.
		old := filepath.Join(home, "old-cli")
		write(t, old, fakeCLI("1.1.0"), 0o755)
		if err := os.MkdirAll(filepath.Dir(cli), 0o755); err != nil {
			t.Fatal(err)
		}
		if err := os.Symlink(old, cli); err != nil {
			t.Fatal(err)
		}
		if st, err = s.Status(ctx, connID); err != nil || st.Version != "1.1.0" || !st.Update {
			t.Fatalf("older: %+v, %v", st, err)
		}

		if st, err = s.Install(ctx, connID); err != nil {
			t.Fatal(err)
		}
		if !st.Installed || st.Version != "1.2.0" || st.Update || st.Error != "" {
			t.Fatalf("after: %+v", st)
		}
		want := []Tool{{Name: "read_file", Title: "Read", Description: "Reads", ReadOnly: true}, {Name: "delete_path", Title: "Delete", Description: "Deletes", Destructive: true}}
		if len(st.Tools) != 2 || st.Tools[0] != want[0] || st.Tools[1] != want[1] {
			t.Fatalf("tools: %+v", st.Tools)
		}
		if fi, err := os.Lstat(cli); err != nil || fi.Mode() != 0o755 {
			t.Fatalf("installed file: %v, %v", fi, err)
		}
		if b, _ := os.ReadFile(old); !strings.Contains(string(b), "1.1.0") {
			t.Fatal("wrote through the link")
		}
	})
}

func TestInstalledButBroken(t *testing.T) {
	s, _, home := setup(t)
	ctx := context.Background()
	cli := filepath.Join(home, ".local/bin/matrix-cli")
	write(t, cli, "#!/bin/sh\necho cannot run here >&2; exit 1\n", 0o755)
	st, err := s.Status(ctx, "local")
	if err != nil || !st.Installed || st.Error != "cannot run here" || !st.Update {
		t.Fatalf("got %+v, %v", st, err)
	}
	write(t, cli, "#!/bin/sh\n", 0o755)
	if st, err = s.Status(ctx, "local"); err != nil || st.Error != "it printed nothing" {
		t.Fatalf("got %+v, %v", st, err)
	}
	// What was installed is tried.
	for _, name := range []string{"matrix-cli-darwin", "matrix-cli-linux-x86_64", "matrix-cli-linux-aarch64"} {
		write(t, filepath.Join(s.bundle, name), "#!/bin/sh\necho no good\n", 0o644)
	}
	if _, err = s.Install(ctx, "local"); err == nil || !strings.Contains(err.Error(), "doesn't run: no good") {
		t.Fatalf("got %v", err)
	}
}

func TestInstallFailures(t *testing.T) {
	s, _, home := setup(t)
	ctx := context.Background()
	bundle := s.bundle
	s.bundle = t.TempDir()
	if st, err := s.Status(ctx, "local"); err != nil || st.Available != "" {
		t.Fatalf("got %+v, %v", st, err)
	}
	if _, err := s.Install(ctx, "local"); err == nil || !strings.Contains(err.Error(), "comes without matrix-cli") {
		t.Fatalf("got %v", err)
	}
	s.bundle = bundle

	write(t, filepath.Join(home, ".local/bin"), "a file in the way", 0o644)
	if _, err := s.Install(ctx, "local"); err == nil || !strings.Contains(err.Error(), "cannot write") {
		t.Fatalf("got %v", err)
	}

	write(t, filepath.Join(home, "bin/uname"), "#!/bin/sh\n[ \"$1\" = -s ] && echo FreeBSD || echo riscv64\n", 0o755)
	if st, err := s.Status(ctx, "local"); err != nil || st.Supported || st.Platform != "FreeBSD riscv64" {
		t.Fatalf("got %+v, %v", st, err)
	}
	if _, err := s.Install(ctx, "local"); err == nil || err.Error() != "there is no matrix-cli for FreeBSD riscv64" {
		t.Fatalf("got %v", err)
	}

	for _, connID := range []string{"gone"} {
		if _, err := s.Status(ctx, connID); err == nil {
			t.Fatal("looked at a machine that isn't connected")
		}
		if _, err := s.Install(ctx, connID); err == nil {
			t.Fatal("installed on a machine that isn't connected")
		}
	}
	write(t, filepath.Join(home, ".profile"), "echo go away >&2; exit 1\n", 0o644)
	if _, err := s.Status(ctx, "local"); err == nil || !strings.Contains(err.Error(), "go away") {
		t.Fatalf("got %v", err)
	}
	write(t, filepath.Join(home, ".profile"), "exit 0\n", 0o644)
	if _, err := s.Status(ctx, "local"); err == nil || !strings.Contains(err.Error(), "no usable answer") {
		t.Fatalf("got %v", err)
	}
}

func TestBinaryPerPlatform(t *testing.T) {
	for platform, want := range map[[2]string]string{
		{"Darwin", "arm64"}: "matrix-cli-darwin", {"Darwin", "x86_64"}: "matrix-cli-darwin",
		{"Linux", "x86_64"}: "matrix-cli-linux-x86_64", {"Linux", "aarch64"}: "matrix-cli-linux-aarch64",
		{"Linux", "armv7l"}: "", {"SunOS", "x86_64"}: "",
	} {
		if got := (machine{system: platform[0], arch: platform[1]}).binary(); got != want {
			t.Errorf("%v: %q, want %q", platform, got, want)
		}
	}
	if got := (machine{system: "Darwin", arch: "arm64"}).platform(); got != "macOS arm64" {
		t.Errorf("got %q", got)
	}
}

func TestSetAgent(t *testing.T) {
	added := map[string]string{
		"claude-code": "mcp add --scope user matrix -- %s mcp",
		"codex":       "mcp add matrix -- %s mcp",
		"devin":       "mcp add --scope user matrix -- %s mcp",
		"grok":        "mcp add --scope user matrix -- %s mcp",
	}
	removed := map[string]string{
		"claude-code": "mcp remove --scope user matrix",
		"codex":       "mcp remove matrix",
		"devin":       "mcp remove --scope user matrix",
		"grok":        "mcp remove --scope user matrix",
	}
	looked := map[string]string{"grok": "inspect --json"}
	onBoth(t, func(t *testing.T, s *Service, connID, home string) {
		ctx := context.Background()
		if err := s.SetAgent(ctx, connID, "codex", true); err == nil || err.Error() != "matrix-cli isn't installed" {
			t.Fatalf("without matrix-cli: %v", err)
		}
		if _, err := s.Install(ctx, connID); err != nil {
			t.Fatal(err)
		}
		cli := filepath.Join(home, ".local/bin/matrix-cli")
		for _, a := range agents {
			state := func(want AgentState) {
				t.Helper()
				if got, err := s.AgentStatus(ctx, connID, a.id); err != nil || got.State != want {
					t.Fatalf("%s is %+v, %v, want %q", a.id, got, err, want)
				}
			}
			ran := func(want string) {
				t.Helper()
				b, _ := os.ReadFile(filepath.Join(home, a.command+".log"))
				lines := strings.Split(strings.TrimSpace(string(b)), "\n")
				if got := lines[len(lines)-1]; got != strings.ReplaceAll(want, "%s", cli) {
					t.Fatalf("%s ran %q", a.id, got)
				}
			}
			state(AgentAbsent)
			if err := s.SetAgent(ctx, connID, a.id, true); err != nil {
				t.Fatal(err)
			}
			ran(added[a.id])
			state(AgentAdded)
			// Adding it again only looks.
			if err := s.SetAgent(ctx, connID, a.id, true); err != nil {
				t.Fatal(err)
			}
			if look := looked[a.id]; look != "" {
				ran(look)
			} else {
				ran("mcp get matrix")
			}
			if err := s.SetAgent(ctx, connID, a.id, false); err != nil {
				t.Fatal(err)
			}
			ran(removed[a.id])
			state(AgentAbsent)
		}
	})
}

func TestAgentFailures(t *testing.T) {
	s, _, home := setup(t)
	ctx := context.Background()
	if _, err := s.AgentStatus(ctx, "local", "vim"); err == nil {
		t.Fatal("asked an agent there isn't")
	}
	if err := s.SetAgent(ctx, "local", "vim", true); err == nil {
		t.Fatal("set up an agent there isn't")
	}
	if _, err := s.AgentStatus(ctx, "gone", "codex"); err == nil {
		t.Fatal("asked on a machine that isn't connected")
	}

	// A server of the user's own that happens to have the name stays.
	write(t, filepath.Join(home, "codex.server"), "Command: chat-server\n", 0o644)
	if got, err := s.AgentStatus(ctx, "local", "codex"); err != nil || got.State != AgentOther {
		t.Fatalf("got %+v, %v", got, err)
	}
	for _, on := range []bool{true, false} {
		if err := s.SetAgent(ctx, "local", "codex", on); err == nil || !strings.Contains(err.Error(), "another MCP server") {
			t.Fatalf("got %v", err)
		}
	}

	write(t, filepath.Join(home, "devin.fails"), "not logged in\n", 0o644)
	if _, err := s.AgentStatus(ctx, "local", "devin"); err == nil || err.Error() != "not logged in" {
		t.Fatalf("got %v", err)
	}
	if err := s.SetAgent(ctx, "local", "devin", true); err == nil || err.Error() != "not logged in" {
		t.Fatalf("got %v", err)
	}
	// It can also fail only when it comes to changing something.
	write(t, filepath.Join(home, ".local/bin/matrix-cli"), fakeCLI("1.2.0"), 0o755)
	write(t, filepath.Join(home, "bin/claude"), "#!/bin/sh\n[ \"$2\" = get ] && exit 1\necho read-only settings\nexit 1\n", 0o755)
	if err := s.SetAgent(ctx, "local", "claude-code", true); err == nil || err.Error() != "read-only settings" {
		t.Fatalf("got %v", err)
	}
	write(t, filepath.Join(home, "bin/claude"), "#!/bin/sh\nexit 3\n", 0o755)
	if _, err := s.AgentStatus(ctx, "local", "claude-code"); err == nil || err.Error() != "claude ended with status 3" {
		t.Fatalf("got %v", err)
	}
}

// Devin reads Claude Code's settings too, and has only its own changed.
func TestAgentWithTheSettingsOfAnother(t *testing.T) {
	s, _, home := setup(t)
	ctx := context.Background()
	server := filepath.Join(home, "devin.server")
	says := func(source string) string {
		return "matrix\n\n  Source   " + source + "\n  Command  /home/me/.local/bin/matrix-cli mcp\n\n"
	}
	write(t, server, says("~/.claude.json"), 0o644)
	if got, err := s.AgentStatus(ctx, "local", "devin"); err != nil || got != (AgentStatus{State: AgentShared, Source: "~/.claude.json"}) {
		t.Fatalf("got %+v, %v", got, err)
	}
	if err := s.SetAgent(ctx, "local", "devin", false); err == nil || err.Error() != "Devin has it from ~/.claude.json, so it can only be removed there" {
		t.Fatalf("got %v", err)
	}
	if err := s.SetAgent(ctx, "local", "devin", true); err != nil {
		t.Fatal(err)
	}
	if b, _ := os.ReadFile(filepath.Join(home, "devin.log")); strings.Contains(string(b), "add") || strings.Contains(string(b), "remove") {
		t.Fatalf("Devin ran %q", b)
	}

	write(t, server, says("~/.config/devin/mcp_config.json"), 0o644)
	if got, err := s.AgentStatus(ctx, "local", "devin"); err != nil || got != (AgentStatus{State: AgentAdded}) {
		t.Fatalf("got %+v, %v", got, err)
	}
	if err := s.SetAgent(ctx, "local", "devin", false); err != nil {
		t.Fatal(err)
	}
	if _, err := os.Stat(server); err == nil {
		t.Fatal("its own is still there")
	}
}

// Grok says which servers it has, and from where, all at once. The JSON is as Grok 2.0.31
// prints it, with fewer fields.
func TestAgentThatIsInspected(t *testing.T) {
	s, _, home := setup(t)
	ctx := context.Background()
	server := func(name, target, more string) string {
		return `{"mcpServers":[{"name":"chat","transport":"stdio","target":"chat-server","source":{"type":"configToml","path":"/h/.grok/config.toml"}},` +
			`{"name":"` + name + `","transport":"stdio","target":"` + target + `",` + more + `}]}`
	}
	const own = `"source":{"type":"configToml","path":"/h/.grok/config.toml"}`
	const claudes = `"source":{"type":"claudeJson","path":"/h/.claude.json"},"vendor":"claude"`
	for _, tt := range []struct {
		name, out string
		want      AgentStatus
	}{
		{"its own", server("matrix", "/h/.local/bin/matrix-cli", own), AgentStatus{State: AgentAdded}},
		{"under another name", server("files", "/h/.local/bin/matrix-cli", own), AgentStatus{State: AgentAbsent}},
		{"another program", server("matrix", "chat-server", own), AgentStatus{State: AgentOther}},
		{"Claude Code's", server("matrix", "/h/.local/bin/matrix-cli", claudes), AgentStatus{State: AgentShared, Source: "/h/.claude.json"}},
		{"Claude Code's, not read", server("matrix", "/h/.local/bin/matrix-cli", claudes+`,"disabled":true`), AgentStatus{State: AgentAbsent}},
	} {
		write(t, filepath.Join(home, "grok.json"), tt.out, 0o644)
		if got, err := s.AgentStatus(ctx, "local", "grok"); err != nil || got != tt.want {
			t.Errorf("%s: got %+v, %v", tt.name, got, err)
		}
	}
	write(t, filepath.Join(home, "grok.json"), "Welcome!", 0o644)
	if _, err := s.AgentStatus(ctx, "local", "grok"); err == nil || !strings.Contains(err.Error(), "cannot read the settings of Grok") {
		t.Errorf("got %v", err)
	}
	// Failing isn't the same as not having it.
	write(t, filepath.Join(home, "bin/grok"), "#!/bin/sh\necho no config >&2\nexit 1\n", 0o755)
	if _, err := s.AgentStatus(ctx, "local", "grok"); err == nil || err.Error() != "no config" {
		t.Errorf("got %v", err)
	}
}

func TestAgentsOffPath(t *testing.T) {
	s, _, home := setup(t)
	ctx := context.Background()
	real := agents
	t.Cleanup(func() { agents = real })
	agents = []agent{
		{id: "off", name: "Off", command: "matrix-test-off", paths: []string{`"$HOME/none"`, `"$HOME"/node/*/bin/off`}},
		{id: "none", name: "None", command: "matrix-test-none", paths: []string{`"$HOME/none"`}},
	}
	write(t, filepath.Join(home, "node/v 1/bin/off"), fakeAgent, 0o755)
	st, err := s.Status(ctx, "local")
	if err != nil || len(st.Agents) != 2 || !st.Agents[0].Found || st.Agents[1].Found {
		t.Fatalf("got %+v, %v", st.Agents, err)
	}
	if got, err := s.AgentStatus(ctx, "local", "off"); err != nil || got.State != AgentAbsent {
		t.Fatalf("got %+v, %v", got, err)
	}
	if _, err := s.AgentStatus(ctx, "local", "none"); err == nil || err.Error() != "None isn't installed" {
		t.Fatalf("got %v", err)
	}
}
