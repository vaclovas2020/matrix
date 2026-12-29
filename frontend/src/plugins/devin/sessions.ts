// Devin CLI in terminals: new sessions, and continuing or removing the sessions of the open
// folder. Devin itself lists and removes them; those of Devin Cloud are left out.
import { createAgent, deleteInBatches, sessionTitle, type AgentSession, type Refusal } from "../agents/cli";
import { CLIENT, INIT, callServer, clip, lastLine, type RpcServer } from "../agents/rpc";
import type { MatrixPluginAPI } from "../api";

/** A robot's head. */
export const ICON = "M3.5 5h9v7.5h-9zM8 5V2.5M6.25 7.75v1.5M9.75 7.75v1.5M1.5 7.75v2M14.5 7.75v2";

/** What installs Devin: its own installer, which puts it in ~/.local/bin and then has the user sign in. */
export const INSTALL_COMMAND = "curl -fsSL https://cli.devin.ai/install.sh | bash";

/** The most sessions Devin lists: the last used ones. */
const MAX_SESSIONS = 50;

/** Ids are UUIDs or words with dashes. Only such ones are listed, so they are safe in a shell command. */
const SAFE_ID = /^[A-Za-z0-9][\w-]*$/;

/** A session as Devin lists it, as far as it is used here. */
interface Listed {
  id: string;
  title: string | null;
  /** Unix seconds. */
  last_activity_at: number;
}

/**
 * Devin's background process, which keeps a session open for a while after its terminal
 * closed. `devin rm` can't remove such a session, but the process itself can.
 */
const DAEMON: RpcServer = {
  name: "Devin",
  args: "acp --process-model daemon",
  handshake: [{ id: INIT, method: "initialize", params: { protocolVersion: 1, clientInfo: CLIENT, clientCapabilities: {} } }],
  envelope: { jsonrpc: "2.0" },
};

/** Removes the sessions ($2…) with the program ($1), and prints a line for each: ok, or why not. */
const REMOVE_SCRIPT = `devin=$1
shift
for id; do
  if out=$("$devin" rm --force "$id" 2>&1 </dev/null); then echo ok; else printf '%s\\n' "$out" | tr '\\n' ' '; echo; fi
done`;

/** What a failed command says, as an error to show. */
function reason(output: string, code?: number): string {
  if (/unrecognized subcommand|unexpected argument|invalid value/.test(output)) return "This version of Devin is too old for that. Update it with “devin update”.";
  return clip(lastLine(output).replace(/^Error: /, "")) || (code === undefined ? "Devin failed." : `Devin ended with status ${code}.`);
}

/** The folder's last used sessions, newest first. */
async function listed(api: MatrixPluginAPI, path: string, connId: string, root: string): Promise<Listed[]> {
  const res = await api.exec(path, ["list", "--format", "json"], { cwd: root });
  if (res.code !== 0) {
    // It may have moved: look for it again next time.
    devin.forget(connId);
    throw new Error(reason(res.stderr || res.stdout, res.code));
  }
  let sessions: unknown;
  try {
    sessions = JSON.parse(res.stdout);
  } catch {
    // Reported below.
  }
  if (!Array.isArray(sessions)) throw new Error("Devin's list of sessions can't be read.");
  return (sessions as Listed[]).filter((s) => SAFE_ID.test(s.id));
}

async function list(api: MatrixPluginAPI, connId: string, root: string): Promise<AgentSession[] | null> {
  const path = await devin.find(api);
  if (!path) return null;
  return (await listed(api, path, connId, root)).map((s) => ({ id: s.id, title: sessionTitle(s.title), mtime: s.last_activity_at }));
}

/** The process id of Devin's background process, or null when none runs. */
async function daemonPid(api: MatrixPluginAPI, path: string): Promise<string | null> {
  const { stdout } = await api.exec(path, ["daemon", "status"], { cwd: "" });
  return /\(pid (\d+)\)/i.exec(stdout)?.[1] ?? null;
}

/** Tries to delete sessions, and resolves to why each is still there, or null. */
async function tryDelete(api: MatrixPluginAPI, path: string, connId: string, root: string, ids: string[]): Promise<(Refusal | null)[]> {
  // `devin rm` takes the start of an id too, so for one that is already gone it could remove
  // another: only those that are there are passed to it.
  const sessions = await listed(api, path, connId, root);
  const there = new Set(sessions.map((s) => s.id));
  const present = ids.filter((id) => there.has(id));
  const results = new Map<string, Refusal | null>();
  if (sessions.length >= MAX_SESSIONS)
    for (const id of ids) if (!there.has(id)) results.set(id, { error: `It isn't among the ${MAX_SESSIONS} last used sessions any more. Refresh the list.` });
  if (!present.length) return ids.map((id) => results.get(id) ?? null);

  const { stdout, stderr } = await api.exec("sh", ["-c", REMOVE_SCRIPT, "sh", path, ...present], { cwd: "", timeout: 300000 });
  const lines = stdout.split("\n");
  const held: string[] = [];
  let daemon: string | null | undefined;
  for (const [i, id] of present.entries()) {
    const line = lines[i]?.trim();
    if (line === "ok") continue;
    const pid = /already open in another process \(PID (\d+)\)/i.exec(line ?? "")?.[1];
    if (!pid) {
      results.set(id, { error: reason(line || stderr) });
      continue;
    }
    daemon ??= await daemonPid(api, path);
    if (pid === daemon) held.push(id);
    else results.set(id, { error: "Devin is still running it.", running: true });
  }
  if (held.length) {
    const replies = await callServer(
      api,
      DAEMON,
      path,
      held.map((sessionId) => ({ method: "session/delete", params: { sessionId } })),
    );
    replies.forEach(({ error }, i) => error !== undefined && results.set(held[i], { error: clip(error) }));
  }
  return ids.map((id) => results.get(id) ?? null);
}

async function deleteSession(api: MatrixPluginAPI, connId: string, root: string, id: string) {
  const path = await devin.locate(api);
  const { error } = await deleteInBatches([id], 1, (ids) => tryDelete(api, path, connId, root, ids));
  if (error) throw new Error(error);
}

async function deleteSessions(api: MatrixPluginAPI, connId: string, root: string): Promise<number> {
  const path = await devin.locate(api);
  const seen = new Set<string>();
  let removed = 0;
  let failure: string | null = null;
  // Devin lists only the last used ones: once those are gone, it lists the ones before.
  for (;;) {
    const ids = (await listed(api, path, connId, root)).map((s) => s.id).filter((id) => !seen.has(id));
    if (!ids.length) break;
    for (const id of ids) seen.add(id);
    const res = await deleteInBatches(ids, MAX_SESSIONS, (batch) => tryDelete(api, path, connId, root, batch));
    removed += res.removed;
    failure ??= res.error;
  }
  if (failure) throw new Error(failure);
  return removed;
}

export const devin = createAgent({
  name: "Devin",
  shortName: "Devin",
  command: "devin",
  paths: ['"$HOME/.local/bin/devin"', "/opt/homebrew/bin/devin", "/usr/local/bin/devin"],
  installCommand: INSTALL_COMMAND,
  installed: '"$HOME/.local/bin/devin"',
  resumeArgs: (id) => `--resume ${id}`,
  tag: "devin",
  icon: ICON,
  iconClass: "text-sky-400",
  list,
  deleteSession,
  deleteSessions,
});
