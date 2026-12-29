// Claude Code in terminals: new sessions, and continuing or removing the sessions of the
// open folder. Sessions are listed and removed by the Go side (remotefs/claude.go).
import { FS } from "../../api";
import { createAgent } from "../agents/cli";

export const ICON = "sparkle";

/** What installs Claude Code: its native installer, which puts it in ~/.local/bin. */
export const INSTALL_COMMAND = "curl -fsSL https://claude.ai/install.sh | bash";

export const claude = createAgent({
  name: "Claude Code",
  shortName: "Claude",
  command: "claude",
  paths: ['"$HOME/.local/bin/claude"', '"$HOME/.claude/local/claude"', "/opt/homebrew/bin/claude", "/usr/local/bin/claude"],
  installCommand: INSTALL_COMMAND,
  installed: '"$HOME/.local/bin/claude"',
  resumeArgs: (id) => `--resume ${id}`,
  tag: "claude",
  icon: ICON,
  iconClass: "text-orange-400",
  list: async (_api, connId, root) => (await FS.ClaudeSessions(connId, root)) ?? [],
  deleteSession: (_api, connId, root, id) => FS.DeleteClaudeSession(connId, root, id),
  deleteSessions: (_api, connId, root) => FS.DeleteClaudeSessions(connId, root),
});

export const {
  isTab: isClaudeTab,
  open: openClaude,
  resume: resumeClaude,
  remove: removeClaudeSession,
  removeAll: removeAllClaudeSessions,
  /** Forgets where Claude Code was found, for tests. */
  forget: forgetClaude,
} = claude;
