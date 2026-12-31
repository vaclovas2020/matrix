// What the plugins for coding agents that run in a terminal share (Claude Code, Codex,
// Devin, Grok): finding the agent where the workspace is, offering to install it, and starting,
// continuing and removing its sessions of the open folder.
import { basename, errMsg } from "../../api";
import type { TermPlace, TermTab } from "../../store";
import type { MatrixPluginAPI, OpenTerminal } from "../api";

/** A conversation an agent recorded for a folder, which it can continue. */
export interface AgentSession {
  /** Goes into a shell command as it is, so it must be safe there. */
  id: string;
  title: string;
  /** Unix seconds of the last change. */
  mtime: number;
}

export interface AgentSpec {
  /** The program's name, e.g. "Claude Code". */
  name: string;
  /** What its sessions and tabs are called after, e.g. "Claude". */
  shortName: string;
  /** What runs it when it is on PATH; also the title of its tabs. */
  command: string;
  /** Where else it may be, as words for the shell: the login shell's PATH can lack these. */
  paths: string[];
  /** What installs it. */
  installCommand: string;
  /** Where that puts it, as a word for the shell, whose PATH may lack it until it is opened again. */
  installed: string;
  /** The arguments that continue a session. */
  resumeArgs: (id: string) => string;
  /** What marks the terminals that run it. */
  tag: string;
  icon: string;
  /** Tailwind classes for the icon's colour. */
  iconClass: string;
  /** The sessions of the folder, newest first; null when the agent isn't installed there. */
  list(api: MatrixPluginAPI, connId: string, root: string): Promise<AgentSession[] | null>;
  deleteSession(api: MatrixPluginAPI, connId: string, root: string, id: string): Promise<unknown>;
  /** Deletes every session of the folder; resolves to how many. */
  deleteSessions(api: MatrixPluginAPI, connId: string, root: string): Promise<number>;
}

/** Where a long title (a whole first prompt, say) is cut off. */
const MAX_TITLE = 200;

/** A session's title from what the agent has for one, on one line. */
export function sessionTitle(text: string | null | undefined): string {
  const line = (text ?? "").trim().replace(/\s+/g, " ") || "Untitled session";
  const chars = [...line];
  return chars.length > MAX_TITLE ? `${chars.slice(0, MAX_TITLE - 1).join("").trim()}…` : line;
}

/** How a removal waits for an agent that is still ending; tests shorten it. */
export const retry = { times: 10, ms: 500 };

/** Why a session couldn't be deleted. */
export interface Refusal {
  error: string;
  /** The agent still runs it, as in a tab that was only just closed. */
  running?: boolean;
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * Deletes sessions, at most `size` at once, with a function that resolves to why each is still
 * there, or null. Resolves to how many are gone, and why others aren't. Those still running are
 * tried again for a while, and the others for as long as that gets some deleted, as one may
 * have to go before another.
 */
export async function deleteInBatches(ids: string[], size: number, remove: (ids: string[]) => Promise<(Refusal | null)[]>) {
  let pending = ids;
  let error: string | null = null;
  for (let attempt = 0; pending.length; attempt++) {
    const failed: string[] = [];
    let running = false;
    for (let i = 0; i < pending.length; i += size) {
      const batch = pending.slice(i, i + size);
      (await remove(batch)).forEach((refusal, j) => {
        if (!refusal) return;
        failed.push(batch[j]);
        running ||= !!refusal.running;
        error = refusal.error;
      });
    }
    const progress = failed.length < pending.length;
    pending = failed;
    if (!pending.length) break;
    if (running && attempt < retry.times) await sleep(retry.ms);
    else if (!progress) break;
  }
  return { removed: ids.length - pending.length, error: pending.length ? error : null };
}

/** Runs the program ($1) with `args` for each id ($2…), and prints a line for each: ok, or what it said. */
const removeScript = (args: string) => `agent=$1
shift
for id; do
  if out=$("$agent" ${args} "$id" 2>&1 </dev/null); then echo ok; else printf '%s\\n' "$out" | tr '\\n' ' '; echo; fi
done`;

/**
 * Removes sessions one after another, with the agent at `path` and its command for that.
 * Resolves to what the agent said for each it couldn't remove, and null for the others.
 */
export async function removeEach(api: MatrixPluginAPI, path: string, args: string, ids: string[]): Promise<(string | null)[]> {
  const { stdout, stderr } = await api.exec("sh", ["-c", removeScript(args), "sh", path, ...ids], { cwd: "", timeout: 300000 });
  const lines = stdout.split("\n");
  return ids.map((_, i) => {
    const line = lines[i]?.trim();
    return line === "ok" ? null : line || stderr;
  });
}

/** Quotes a word for the shell. */
const quote = (s: string) => `'${s.replace(/'/g, `'\\''`)}'`;

/** Prints what runs the agent: its command when that is on PATH, else the first path that has it. */
const findScript = ({ command, paths }: AgentSpec) =>
  [
    `command -v ${command} >/dev/null 2>&1 && { echo ${command}; exit 0; }`,
    `for p in ${paths.join(" ")}; do`,
    '  [ -x "$p" ] && { echo "$p"; exit 0; }',
    "done",
    "exit 1",
  ].join("\n");

export type Agent = ReturnType<typeof createAgent>;

export function createAgent(spec: AgentSpec) {
  const { name, shortName, command, tag, icon } = spec;
  /** What runs the agent where the workspace is, as found there, by connection. */
  const found = new Map<string, string>();

  /**
   * What runs the agent where the workspace is: its command, or its path when it isn't on PATH;
   * null when it isn't there, and its command when that can't be checked, as with nothing connected.
   */
  async function find(api: MatrixPluginAPI): Promise<string | null> {
    const { connId } = api.workspace();
    if (!connId) return command;
    const known = found.get(connId);
    if (known) return known;
    try {
      const res = await api.exec("sh", ["-c", findScript(spec)], { timeout: 15000 });
      if (!res) return command;
      if (res.code !== 0) return res.code === 1 ? null : command;
      const path = res.stdout.trim().split("\n").pop()?.trim() || command;
      found.set(connId, path);
      return path;
    } catch {
      return command;
    }
  }

  /** Finds the agent; fails when it isn't there. */
  async function locate(api: MatrixPluginAPI): Promise<string> {
    const path = await find(api);
    if (!path) throw new Error(`${name} isn't installed on ${api.workspace().where}.`);
    return path;
  }

  /**
   * Runs the agent with `args` in a new terminal, once it is found where the workspace is.
   * When it isn't there, it offers to install it, and the terminal installs it, then runs it.
   */
  async function run(api: MatrixPluginAPI, args: string, opts: Omit<OpenTerminal, "command">) {
    const path = await find(api);
    const tail = args ? ` ${args}` : "";
    // Its tab is named after the command also when it runs by its path.
    if (path) return api.terminals.open({ title: command, ...opts, command: `${path === command ? command : quote(path)}${tail}` });
    const { where } = api.workspace();
    const choice = await api.confirm(
      `${name} isn't installed`,
      `${name} isn't installed on ${where}. Install it there and start the session?`,
      [
        { id: "install", label: `Install ${name}`, primary: true },
        { id: "cancel", label: "Not now" },
      ],
      spec.installCommand,
    );
    if (choice !== "install") return;
    return api.terminals.open({ title: command, ...opts, command: `${spec.installCommand} && ${spec.installed}${tail}` });
  }

  /** Whether a terminal tab runs the agent. */
  const isTab = (t: Pick<TermTab, "tag">) => t.tag === tag;

  /** Running tabs of the agent where the open folder is: all of them, or those resuming `session`. */
  function tabs(api: MatrixPluginAPI, session?: string) {
    const kind = api.workspace().remote ? "remote" : "local";
    return api.terminals.list().filter((t) => !t.exited && t.kind === kind && (session ? t.session === session : isTab(t)));
  }

  return {
    ...spec,
    find,
    locate,
    isTab,

    /** Forgets where the agent was found: on one connection, or on all. */
    forget(connId?: string) {
      if (connId === undefined) found.clear();
      else found.delete(connId);
    },

    /**
     * Opens the agent in a new terminal: on the remote host when connected, else locally. It
     * offers to install it there first when it is missing.
     */
    open: (api: MatrixPluginAPI, place: TermPlace = "panel") => run(api, "", { place, icon, tag }),

    /**
     * Continues a session of the open folder in a tab of the main area, or shows the tab already
     * running it. It runs where the session was listed from: the remote host when connected, and
     * offers to install the agent there first when it is missing.
     */
    resume(api: MatrixPluginAPI, session: Pick<AgentSession, "id" | "title">) {
      const open = api.terminals.list().find((t) => t.session === session.id && !t.exited);
      if (open) {
        api.terminals.show(open.id);
        return Promise.resolve();
      }
      return run(api, spec.resumeArgs(session.id), { place: "editor", title: session.title, session: session.id, icon, tag });
    },

    /**
     * Deletes a session of the open folder, once the user agrees; a tab running it is closed
     * first, so it doesn't write the session again. Resolves to whether it was deleted.
     */
    async remove(api: MatrixPluginAPI, session: Pick<AgentSession, "id" | "title">): Promise<boolean> {
      const { connId, root } = api.workspace();
      if (!connId || !root) return false;
      const open = tabs(api, session.id);
      const choice = await api.confirm(
        `Remove ${shortName} session?`,
        `“${session.title}” is deleted and can't be resumed any more.${open.length ? " Its tab is closed." : ""}`,
        [
          { id: "remove", label: "Remove", danger: true },
          { id: "cancel", label: "Cancel", primary: true },
        ],
      );
      if (choice !== "remove") return false;
      for (const t of open) api.terminals.close(t.id);
      try {
        await spec.deleteSession(api, connId, root, session.id);
        return true;
      } catch (e) {
        api.toast(`Cannot remove the session: ${errMsg(e)}`, true);
        return false;
      }
    },

    /** Deletes every session of the open folder, once the user agrees, closing the agent's tabs first. */
    async removeAll(api: MatrixPluginAPI): Promise<boolean> {
      const { connId, root } = api.workspace();
      if (!connId || !root) return false;
      const open = tabs(api);
      const closing = open.length === 1 ? `The open ${shortName} tab is` : `The ${open.length} open ${shortName} tabs are`;
      const choice = await api.confirm(
        `Remove all ${shortName} sessions?`,
        `Every ${shortName} session of ${basename(root)} is deleted and can't be resumed any more.${open.length ? ` ${closing} closed.` : ""}`,
        [
          { id: "remove", label: "Remove All", danger: true },
          { id: "cancel", label: "Cancel", primary: true },
        ],
      );
      if (choice !== "remove") return false;
      for (const t of open) api.terminals.close(t.id);
      try {
        const n = await spec.deleteSessions(api, connId, root);
        api.toast(`Removed ${n} ${shortName} session${n === 1 ? "" : "s"}.`);
      } catch (e) {
        api.toast(`Cannot remove all sessions: ${errMsg(e)}`, true);
      }
      // Some may be gone even when others failed.
      return true;
    },
  };
}
