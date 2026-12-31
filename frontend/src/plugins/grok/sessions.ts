// Grok in terminals: new sessions, and continuing or removing the sessions of the open folder.
// Grok itself lists and removes them.
import { createAgent, deleteInBatches, removeEach, sessionTitle, type AgentSession, type Refusal } from "../agents/cli";
import { CLIENT, INIT, callServer, clip, lastLine, type RpcServer } from "../agents/rpc";
import type { MatrixPluginAPI } from "../api";

/** A ring with a stroke through it. */
export const ICON = "M12.75 8a4.75 4.75 0 1 1-9.5 0a4.75 4.75 0 0 1 9.5 0zM2.5 13.5l11-11";

/** What installs Grok: its own installer, which puts it in ~/.local/bin and asks nothing. */
export const INSTALL_COMMAND = "curl -fsSL https://x.ai/cli/unified/install.sh | bash";

/** How many of the most recent sessions are shown. */
const MAX_SESSIONS = 50;

/** Only such ids are listed, so they are safe to put in a shell command. */
const UUID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;

/** A session as Grok lists it, as far as it is used here. */
interface Listed {
  sessionId: string;
  title?: string | null;
  /** An ISO date. */
  updatedAt?: string | null;
}

/**
 * The server Grok has for editors. `grok sessions list` isn't used, as it is made to be read:
 * it cuts titles off, has no times, and adds the sessions of the repo's other worktrees.
 */
const SERVER: RpcServer = {
  name: "Grok",
  args: "agent --no-leader stdio",
  handshake: [{ id: INIT, method: "initialize", params: { protocolVersion: 1, clientInfo: CLIENT, clientCapabilities: {} } }],
  envelope: { jsonrpc: "2.0" },
};

/** What Grok failed with, as an error to show. */
function reason(output: string): string {
  if (/method not found|unrecognized subcommand|unexpected argument/i.test(output)) return "This version of Grok is too old for that. Update it with “grok update”.";
  return clip(lastLine(output).replace(/^Error: /, "")) || "Grok failed.";
}

/** The folder's sessions, newest first; Grok may leave out the oldest when there are many. */
async function listed(api: MatrixPluginAPI, path: string, connId: string, root: string): Promise<Listed[]> {
  try {
    // Some versions list only 30 unless asked for more.
    const params = { cwd: root, _meta: { "x.ai/limit": MAX_SESSIONS } };
    const [reply] = await callServer(api, SERVER, path, [{ method: "session/list", params }]);
    if (reply.error !== undefined) throw new Error(reason(reply.error));
    return (reply.result as { sessions: Listed[] }).sessions.filter((s) => UUID.test(s.sessionId));
  } catch (e) {
    // It may have moved: look for it again next time.
    grok.forget(connId);
    throw e;
  }
}

async function list(api: MatrixPluginAPI, connId: string, root: string): Promise<AgentSession[] | null> {
  const path = await grok.find(api);
  if (!path) return null;
  const sessions = await listed(api, path, connId, root);
  return sessions.slice(0, MAX_SESSIONS).map((s) => ({
    id: s.sessionId,
    title: sessionTitle(s.title),
    mtime: (Date.parse(s.updatedAt ?? "") || 0) / 1000,
  }));
}

/** Runs the SQL ($1) on the database of Grok's sidebar, where there is one. */
const SIDEBAR_SCRIPT = `db="\${GROK_HOME:-$HOME/.grok}/dashboard/workspace.db"
[ -f "$db" ] || exit 0
exec sqlite3 -bail -cmd '.timeout 3000' "$db" "$1"`;

/**
 * Takes deleted sessions off the list in Grok's own sidebar, as its /delete does: `grok
 * sessions delete` leaves them there, where they can't be opened any more. The database is
 * internal to Grok, and sqlite3 may be missing, so when this fails they just stay on that list.
 */
async function clearFromSidebar(api: MatrixPluginAPI, ids: string[]) {
  const rows = `FROM members WHERE kind = 'build' AND session_id IN (${ids.map((id) => `'${id}'`).join(", ")})`;
  const sql = `BEGIN IMMEDIATE; INSERT OR REPLACE INTO archived_sessions (session_id) SELECT session_id ${rows}; DELETE ${rows}; COMMIT;`;
  try {
    await api.exec("sh", ["-c", SIDEBAR_SCRIPT, "sh", sql], { cwd: "", timeout: 15000 });
  } catch {
    // The sessions themselves are deleted.
  }
}

/** Deletes sessions. Grok refuses one that is still open, and takes one that is gone for deleted. */
function deleteAll(api: MatrixPluginAPI, path: string, ids: string[]) {
  return deleteInBatches(ids, MAX_SESSIONS, async (batch) => {
    const said = await removeEach(api, path, "sessions delete", batch);
    const deleted = batch.filter((_, i) => said[i] === null);
    if (deleted.length) await clearFromSidebar(api, deleted);
    return said.map((why): Refusal | null => {
      if (why === null) return null;
      return /open in another grok/i.test(why) ? { error: "Grok is still running it.", running: true } : { error: reason(why) };
    });
  });
}

async function deleteSession(api: MatrixPluginAPI, _connId: string, _root: string, id: string) {
  const { error } = await deleteAll(api, await grok.locate(api), [id]);
  if (error) throw new Error(error);
}

async function deleteSessions(api: MatrixPluginAPI, connId: string, root: string): Promise<number> {
  const path = await grok.locate(api);
  const seen = new Set<string>();
  let removed = 0;
  let failure: string | null = null;
  // Once those it lists are gone, Grok lists older ones it left out.
  for (;;) {
    const ids = (await listed(api, path, connId, root)).map((s) => s.sessionId).filter((id) => !seen.has(id));
    if (!ids.length) break;
    for (const id of ids) seen.add(id);
    const res = await deleteAll(api, path, ids);
    removed += res.removed;
    failure ??= res.error;
  }
  if (failure) throw new Error(failure);
  return removed;
}

export const grok = createAgent({
  name: "Grok",
  shortName: "Grok",
  command: "grok",
  paths: ['"$HOME/.local/bin/grok"', '"$HOME/.grok/bin/grok"', "/opt/homebrew/bin/grok", "/usr/local/bin/grok"],
  installCommand: INSTALL_COMMAND,
  installed: '"$HOME/.local/bin/grok"',
  resumeArgs: (id) => `--resume ${id}`,
  tag: "grok",
  icon: ICON,
  iconClass: "text-violet-400",
  list,
  deleteSession,
  deleteSessions,
});
