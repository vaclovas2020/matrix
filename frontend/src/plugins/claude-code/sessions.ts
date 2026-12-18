// Claude Code in terminals: new sessions, and continuing or removing the sessions of the
// open folder. Sessions are listed and removed by the Go side (remotefs/claude.go).
import { FS, basename, errMsg, type ClaudeSession } from "../../api";
import type { TermPlace, TermTab } from "../../store";
import type { MatrixPluginAPI } from "../api";

/** What marks the terminals that run Claude Code. */
export const TAG = "claude";
export const ICON = "sparkle";

/** Whether a terminal tab runs Claude Code. */
export const isClaudeTab = (t: Pick<TermTab, "tag">) => t.tag === TAG;

/** Opens Claude Code in a new terminal: on the remote host when connected, else locally. */
export function openClaude(api: MatrixPluginAPI, place: TermPlace = "panel") {
  return api.terminals.open({ command: "claude", place, icon: ICON, tag: TAG });
}

/**
 * Continues a Claude Code session of the open folder in a tab of the main area, or shows the
 * tab already running it. It runs where the session was listed from: the remote host when connected.
 */
export function resumeClaude(api: MatrixPluginAPI, session: Pick<ClaudeSession, "id" | "title">) {
  const open = api.terminals.list().find((t) => t.session === session.id && !t.exited);
  if (open) {
    api.terminals.show(open.id);
    return Promise.resolve();
  }
  return api.terminals.open({ command: `claude --resume ${session.id}`, place: "editor", title: session.title, session: session.id, icon: ICON, tag: TAG });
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
