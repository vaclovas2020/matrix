// Claude Code in terminals: new sessions, and continuing or removing the sessions of the
// open folder. Sessions are listed and removed by the Go side (remotefs/claude.go).
import { FS, basename, errMsg, type ClaudeSession } from "../../api";
import type { TermPlace, TermTab } from "../../store";
import type { MatrixPluginAPI, OpenTerminal } from "../api";

/** What marks the terminals that run Claude Code. */
export const TAG = "claude";
export const ICON = "sparkle";

/** Whether a terminal tab runs Claude Code. */
export const isClaudeTab = (t: Pick<TermTab, "tag">) => t.tag === TAG;

/** What installs Claude Code: its native installer, which puts it in ~/.local/bin. */
export const INSTALL_COMMAND = "curl -fsSL https://claude.ai/install.sh | bash";
/** Where the installer puts it, which the shell's PATH may lack until it is opened again. */
const INSTALLED = '"$HOME/.local/bin/claude"';

/**
 * Finds Claude Code where the workspace is: on PATH, or where its installers put it, for the
 * login shell's PATH (which a terminal's may extend) can lack those. Prints what runs it.
 */
const FIND_SCRIPT = [
  "command -v claude >/dev/null 2>&1 && { echo claude; exit 0; }",
  'for p in "$HOME/.local/bin/claude" "$HOME/.claude/local/claude" /opt/homebrew/bin/claude /usr/local/bin/claude; do',
  '  [ -x "$p" ] && { echo "$p"; exit 0; }',
  "done",
  "exit 1",
].join("\n");

/** What runs Claude Code where the workspace is, as found there, by connection. */
const found = new Map<string, string>();

/** Quotes a word for the shell. */
const quote = (s: string) => `'${s.replace(/'/g, `'\\''`)}'`;

/**
 * What runs Claude Code where the workspace is: "claude", or its path when it isn't on PATH;
 * null when it isn't there, and "claude" when that can't be checked, as with nothing connected.
 */
async function findClaude(api: MatrixPluginAPI): Promise<string | null> {
  const { connId } = api.workspace();
  if (!connId) return "claude";
  const known = found.get(connId);
  if (known) return known;
  try {
    const res = await api.exec("sh", ["-c", FIND_SCRIPT], { timeout: 15000 });
    if (!res) return "claude";
    if (res.code !== 0) return res.code === 1 ? null : "claude";
    const path = res.stdout.trim().split("\n").pop()?.trim();
    const command = !path || path === "claude" ? "claude" : quote(path);
    found.set(connId, command);
    return command;
  } catch {
    return "claude";
  }
}

/** Forgets where Claude Code was found, for tests. */
export function forgetClaude() {
  found.clear();
}

/**
 * Runs Claude Code with `args` in a new terminal, once it is found where the workspace is.
 * When it isn't there, it offers to install it, and the terminal installs it, then runs it.
 */
async function runClaude(api: MatrixPluginAPI, args: string, opts: Omit<OpenTerminal, "command">) {
  const claude = await findClaude(api);
  const tail = args ? ` ${args}` : "";
  // Its tab is named "claude" also when it runs by its path.
  if (claude) return api.terminals.open({ title: "claude", ...opts, command: `${claude}${tail}` });
  const { where } = api.workspace();
  const choice = await api.confirm(
    "Claude Code isn't installed",
    `Claude Code isn't installed on ${where}. Install it there and start the session?`,
    [
      { id: "install", label: "Install Claude Code", primary: true },
      { id: "cancel", label: "Not now" },
    ],
    INSTALL_COMMAND,
  );
  if (choice !== "install") return;
  return api.terminals.open({ title: "claude", ...opts, command: `${INSTALL_COMMAND} && ${INSTALLED}${tail}` });
}

/**
 * Opens Claude Code in a new terminal: on the remote host when connected, else locally. It
 * offers to install Claude Code there first when it is missing.
 */
export function openClaude(api: MatrixPluginAPI, place: TermPlace = "panel") {
  return runClaude(api, "", { place, icon: ICON, tag: TAG });
}

/**
 * Continues a Claude Code session of the open folder in a tab of the main area, or shows the
 * tab already running it. It runs where the session was listed from: the remote host when connected,
 * and offers to install Claude Code there first when it is missing.
 */
export function resumeClaude(api: MatrixPluginAPI, session: Pick<ClaudeSession, "id" | "title">) {
  const open = api.terminals.list().find((t) => t.session === session.id && !t.exited);
  if (open) {
    api.terminals.show(open.id);
    return Promise.resolve();
  }
  return runClaude(api, `--resume ${session.id}`, { place: "editor", title: session.title, session: session.id, icon: ICON, tag: TAG });
}

/** Running tabs of Claude Code where the open folder is: all of them, or those resuming `session`. */
function claudeTabs(api: MatrixPluginAPI, session?: string) {
  const kind = api.workspace().remote ? "remote" : "local";
  return api.terminals.list().filter((t) => !t.exited && t.kind === kind && (session ? t.session === session : isClaudeTab(t)));
}

/**
 * Deletes a Claude Code session of the open folder, once the user agrees; a tab running it is
 * closed first, so it doesn't write the session again. Resolves to whether it was deleted.
 */
export async function removeClaudeSession(api: MatrixPluginAPI, session: Pick<ClaudeSession, "id" | "title">): Promise<boolean> {
  const { connId, root } = api.workspace();
  if (!connId || !root) return false;
  const tabs = claudeTabs(api, session.id);
  const choice = await api.confirm("Remove Claude session?", `“${session.title}” is deleted and can't be resumed any more.${tabs.length ? " Its tab is closed." : ""}`, [
    { id: "remove", label: "Remove", danger: true },
    { id: "cancel", label: "Cancel", primary: true },
  ]);
  if (choice !== "remove") return false;
  for (const t of tabs) api.terminals.close(t.id);
  try {
    await FS.DeleteClaudeSession(connId, root, session.id);
    return true;
  } catch (e) {
    api.toast(`Cannot remove the session: ${errMsg(e)}`, true);
    return false;
  }
}

/** Deletes every Claude Code session of the open folder, once the user agrees, closing Claude tabs first. */
export async function removeAllClaudeSessions(api: MatrixPluginAPI): Promise<boolean> {
  const { connId, root } = api.workspace();
  if (!connId || !root) return false;
  const tabs = claudeTabs(api);
  const choice = await api.confirm(
    "Remove all Claude sessions?",
    `Every Claude session of ${basename(root)} is deleted and can't be resumed any more.${
      tabs.length ? ` ${tabs.length === 1 ? "The open Claude tab is" : `The ${tabs.length} open Claude tabs are`} closed.` : ""
    }`,
    [
      { id: "remove", label: "Remove All", danger: true },
      { id: "cancel", label: "Cancel", primary: true },
    ],
  );
  if (choice !== "remove") return false;
  for (const t of tabs) api.terminals.close(t.id);
  try {
    const n = await FS.DeleteClaudeSessions(connId, root);
    api.toast(`Removed ${n} Claude session${n === 1 ? "" : "s"}.`);
  } catch (e) {
    api.toast(`Cannot remove all sessions: ${errMsg(e)}`, true);
  }
  // Some may be gone even when others failed.
  return true;
}
