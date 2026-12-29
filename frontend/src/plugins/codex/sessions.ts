// Codex in terminals: new sessions, and continuing or removing the sessions of the open
// folder. Codex itself lists and removes them (see rpc.ts).
import { createAgent, deleteInBatches, retry, sessionTitle, type AgentSession } from "../agents/cli";
import type { Call } from "../agents/rpc";
import type { MatrixPluginAPI } from "../api";
import { callCodex } from "./rpc";

export { retry };

/** A hexagon with a prompt in it. */
export const ICON = "M8 1.75l5.4 3.1v6.3L8 14.25l-5.4-3.1v-6.3zM5.75 6.25L7.5 8l-1.75 1.75M8.75 10h2";

/** What installs Codex: its own installer, which puts it in ~/.local/bin and then asks nothing. */
export const INSTALL_COMMAND = "curl -fsSL https://chatgpt.com/codex/install.sh | CODEX_NON_INTERACTIVE=1 sh";

/** How many of the most recent sessions are listed. */
const MAX_SESSIONS = 50;
/** The most sessions Codex lists at once, and the most removed in one run of it. */
const PAGE = 100;

/** Only such ids are listed, so they are safe to put in a shell command. */
const UUID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;

/** A session as Codex lists it, as far as it is used here. */
interface Thread {
  id: string;
  /** What the user named it. */
  name?: string | null;
  /** The first prompt. */
  preview?: string;
  updatedAt: number;
}

/** callCodex, which looks for Codex again next time when it fails, as it may have moved. */
async function call(api: MatrixPluginAPI, path: string, connId: string, calls: Call[]) {
  try {
    return await callCodex(api, path, calls);
  } catch (e) {
    codex.forget(connId);
    throw e;
  }
}

/** One page of the folder's sessions, newest first: those `codex resume` offers there. */
async function listPage(api: MatrixPluginAPI, path: string, connId: string, root: string, limit: number, cursor: string | null) {
  // Without modelProviders, only sessions with the current provider are listed.
  const params = { cwd: root, sortKey: "updated_at", modelProviders: [], limit, cursor };
  const [reply] = await call(api, path, connId, [{ method: "thread/list", params }]);
  if (reply.error !== undefined) throw new Error(reply.error);
  const { data, nextCursor } = reply.result as { data: Thread[]; nextCursor?: string | null };
  return { threads: data.filter((t) => UUID.test(t.id)), next: nextCursor ?? null };
}

async function list(api: MatrixPluginAPI, connId: string, root: string): Promise<AgentSession[] | null> {
  const path = await codex.find(api);
  if (!path) return null;
  const { threads } = await listPage(api, path, connId, root, MAX_SESSIONS, null);
  return threads.map((t) => ({ id: t.id, title: sessionTitle(t.name || t.preview), mtime: t.updatedAt }));
}

/**
 * Deletes sessions. Codex refuses one that is still running, and one that others were forked
 * from, until those are gone.
 */
async function deleteThreads(api: MatrixPluginAPI, connId: string, ids: string[]) {
  const path = await codex.locate(api);
  return deleteInBatches(ids, PAGE, async (batch) => {
    const replies = await call(
      api,
      path,
      connId,
      batch.map((threadId) => ({ method: "thread/delete", params: { threadId } })),
    );
    return replies.map(({ error }) => {
      // One that is already gone is as good as deleted.
      if (error === undefined || /no rollout found/.test(error)) return null;
      return /active writer/.test(error) ? { error: "Codex is still running it.", running: true } : { error };
    });
  });
}

async function deleteSession(api: MatrixPluginAPI, connId: string, _root: string, id: string) {
  const { error } = await deleteThreads(api, connId, [id]);
  if (error) throw new Error(error);
}

async function deleteSessions(api: MatrixPluginAPI, connId: string, root: string): Promise<number> {
  const path = await codex.locate(api);
  const ids = new Set<string>();
  let cursor: string | null = null;
  do {
    const page = await listPage(api, path, connId, root, PAGE, cursor);
    for (const t of page.threads) ids.add(t.id);
    // A cursor that comes back would never end.
    cursor = page.next === cursor ? null : page.next;
  } while (cursor);
  const { removed, error } = await deleteThreads(api, connId, [...ids]);
  if (error) throw new Error(error);
  return removed;
}

export const codex = createAgent({
  name: "Codex",
  shortName: "Codex",
  command: "codex",
  paths: [
    '"$HOME/.local/bin/codex"',
    "/opt/homebrew/bin/codex",
    "/usr/local/bin/codex",
    // Where npm, nvm's npm and bun put it.
    '"$HOME/.npm-global/bin/codex"',
    '"$HOME"/.nvm/versions/node/*/bin/codex',
    '"$HOME/.bun/bin/codex"',
  ],
  installCommand: INSTALL_COMMAND,
  installed: '"$HOME/.local/bin/codex"',
  resumeArgs: (id) => `resume ${id}`,
  tag: "codex",
  icon: ICON,
  iconClass: "text-teal-400",
  list,
  deleteSession,
  deleteSessions,
});
