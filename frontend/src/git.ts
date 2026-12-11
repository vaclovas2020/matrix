// State and actions of the git panel and the branch picker. Kept outside the components so that a half-written
// commit message and running commands survive switching the sidebar to the file tree.
import { useEffect } from "react";
import { create } from "zustand";
import { Git, basename, errMsg, isInside, type Branch, type FileStatus, type GitStatus } from "./api";
import { confirmDialog, refreshTree, saveFile, syncOpenFiles, toast, useApp } from "./store";

interface GitState {
  /** Last known status, or null before the first one arrives. */
  status: GitStatus | null;
  /** Why the status could not be read. */
  error: string | null;
  /** Command that is running now; others wait until it's done. */
  busy: GitCommand | null;
  message: string;
}

export type GitCommand = "stage" | "unstage" | "commit" | "fetch" | "pull" | "push" | "switch";

const initial: GitState = { status: null, error: null, busy: null, message: "" };

export const useGit = create<GitState>(() => initial);

const set = useGit.setState;
const get = useGit.getState;

/** Identifies the latest status request or command, so that outdated results are dropped. */
let latest = 0;

/** The fetch that runs in the background while the branch picker is open (see updateBranches). */
let updating: Promise<void> | null = null;

// Another folder was opened: forget this repository.
useApp.subscribe((s, prev) => {
  if (s.root === prev.root) return;
  latest++;
  updating = null;
  set(initial, true);
});

export const stagedFiles = (st: GitStatus) => (st.files ?? []).filter((f) => f.index && !f.conflict);
export const changedFiles = (st: GitStatus) => (st.files ?? []).filter((f) => f.worktree && !f.conflict);
export const conflictedFiles = (st: GitStatus) => (st.files ?? []).filter((f) => f.conflict);

/** Whether there is an upstream branch to pull from, and no merge or rebase in the way. */
export const canPullFrom = (st: GitStatus) => !st.operation && !!st.upstream;

/** Whether pushing can work: there is something new to push or publish, and the remote has nothing to pull first. */
export const canPushTo = (st: GitStatus) =>
  !!st.branch && !!st.commit && (st.upstream ? st.ahead > 0 && st.behind === 0 : st.hasRemote);

export async function refreshStatus() {
  const { conn, root } = useApp.getState();
  if (!conn || !root || get().busy) return;
  const request = ++latest;
  try {
    const status = await Git.Status(conn.id, root);
    if (request === latest) set({ status, error: null });
  } catch (e) {
    if (request === latest) set({ error: errMsg(e) });
  }
}

/** How often the status is read again, to notice outside changes: while the git panel is visible, and otherwise. */
const PANEL_REFRESH_MS = 5000;
const BACKGROUND_REFRESH_MS = 15000;

/** Keeps the status up to date. Used once, by the status bar, which is always there. */
export function useGitRefresh() {
  const conn = useApp((s) => s.conn);
  const root = useApp((s) => s.root);
  const panelVisible = useApp((s) => s.sidebarOpen && s.sidebarView === "git");
  // Changes whenever a file is saved.
  const saves = useApp((s) => s.files.map((f) => f.mtime).join());

  useEffect(() => {
    if (!conn || !root) return;
    let timer: number | undefined;
    let stopped = false;
    const tick = async () => {
      if (!document.hidden) await refreshStatus();
      if (!stopped) timer = window.setTimeout(tick, panelVisible ? PANEL_REFRESH_MS : BACKGROUND_REFRESH_MS);
    };
    void tick();
    return () => {
      stopped = true;
      window.clearTimeout(timer);
    };
  }, [conn, root, panelVisible, saves]);
}

/** Runs one git command at a time and shows git's output if it fails. Returns whether it worked. */
async function run(busy: GitCommand, title: string, command: (connId: string, root: string) => Promise<void>) {
  const { conn } = useApp.getState();
  const { status, busy: other } = get();
  if (!conn || !status?.repo || other) return false;
  const request = ++latest;
  set({ busy });
  let failure: string | null = null;
  try {
    await command(conn.id, status.root);
  } catch (e) {
    failure = errMsg(e);
  }
  // A failed command can have changed files too, e.g. a pull that ended in a conflict.
  if (request === latest) {
    if (busy === "commit" || busy === "pull" || busy === "switch") {
      await syncOpenFiles(status.root);
      refreshTree();
    }
  }
  if (request === latest) {
    set({ busy: null });
    void refreshStatus();
  }
  if (failure !== null) {
    void confirmDialog(title, "Git reported:", [{ id: "ok", label: "OK", primary: true }], failure);
  }
  return failure === null;
}

/** Git only sees what's on disk: offers to save open editors first. Returns false if cancelled. */
async function offerSave(action: string): Promise<boolean> {
  const root = get().status?.root;
  if (!root) return false;
  const dirty = useApp.getState().files.filter((f) => f.dirty && isInside(f.path, root));
  if (!dirty.length) return true;
  const choice = await confirmDialog(
    "Unsaved changes",
    `${dirty.length} open file(s) have changes that are not saved yet.`,
    [
      { id: "save", label: `Save All & ${action}`, primary: true },
      { id: "skip", label: `${action} Without Saving` },
      { id: "cancel", label: "Cancel" },
    ],
    dirty.map((f) => f.path).join("\n"),
  );
  if (choice === "save") {
    for (const f of dirty) if (!(await saveFile(f.path))) return false;
  }
  return choice === "save" || choice === "skip";
}

/** A renamed file is two changes to git: the old path and the new one. */
const pathsOf = (f: FileStatus) => (f.origPath ? [f.origPath, f.path] : [f.path]);

export async function stage(file?: FileStatus) {
  if (file?.conflict) {
    const choice = await confirmDialog("Mark as resolved?", `Staging ${basename(file.path)} tells git that its conflict is resolved.`, [
      { id: "stage", label: "Mark as Resolved", primary: true },
      { id: "cancel", label: "Cancel" },
    ]);
    if (choice !== "stage") return;
  }
  await run("stage", "Staging failed", (id, root) => Git.Stage(id, root, file ? pathsOf(file) : []));
}

export async function unstage(file?: FileStatus) {
  await run("unstage", "Unstaging failed", (id, root) => Git.Unstage(id, root, file ? pathsOf(file) : []));
}

/** Commits the staged files, or everything if nothing is staged. */
export async function commit() {
  const { status, message } = get();
  if (!status) return;
  const all = !status.operation && stagedFiles(status).length === 0;
  if (!(await offerSave("Commit"))) return;
  if (!(await run("commit", "Commit failed", (id, root) => Git.Commit(id, root, message, all)))) return;
  // Keep what was typed for the next commit in the meantime.
  if (get().message === message) set({ message: "" });
  toast(`Committed${status.branch ? ` to ${status.branch}` : ""}`);
}

// These wait for a background fetch: two git commands that update the same remote branches
// at once can fail.

export async function fetchRemote() {
  if (await run("fetch", "Fetch failed", (id, root) => settled().then(() => Git.Fetch(id, root)))) toast("Fetched");
}

export async function pull() {
  if (!(await offerSave("Pull"))) return;
  if (await run("pull", "Pull failed", (id, root) => settled().then(() => Git.Pull(id, root)))) toast("Pulled");
}

export async function push() {
  if (await run("push", "Push failed", (id, root) => settled().then(() => Git.Push(id, root)))) toast("Pushed");
}

const settled = async () => updating?.catch(() => {});

export async function switchBranch(branch: Branch) {
  if (!(await offerSave("Switch"))) return;
  await run("switch", `Could not switch to ${branch.name}`, (id, root) => Git.Switch(id, root, branch));
}

export async function createBranch(name: string) {
  await run("switch", `Could not create ${name}`, (id, root) => Git.CreateBranch(id, root, name));
}

export async function listBranches(): Promise<Branch[]> {
  const { conn } = useApp.getState();
  const { status } = get();
  if (!conn || !status?.repo) return [];
  return (await Git.Branches(conn.id, status.root)) ?? [];
}

/**
 * Asks the remotes which branches they have now, and lists them again. Rejects if that
 * didn't work, e.g. offline.
 */
export async function updateBranches(): Promise<Branch[]> {
  const { conn } = useApp.getState();
  const { status, busy } = get();
  if (conn && status?.repo && status.hasRemote && !busy) {
    if (!updating) {
      const fetching: Promise<void> = Git.Fetch(conn.id, status.root).finally(() => {
        // Another folder may have been opened, with a fetch of its own.
        if (updating === fetching) updating = null;
      });
      updating = fetching;
    }
    await updating;
    void refreshStatus(); // commits to pull may have turned up
  }
  return listBranches();
}
