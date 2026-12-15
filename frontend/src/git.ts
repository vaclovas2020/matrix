// State and actions of the git panel and the branch picker. Kept outside the components so that a half-written
// commit message and running commands survive switching the sidebar to the file tree.
import { useEffect } from "react";
import { create } from "zustand";
import { Git, basename, errMsg, isInside, type Branch, type DeletedBranch, type DeletedTag, type FileStatus, type GitStatus } from "./api";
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

export type GitCommand = "stage" | "unstage" | "commit" | "fetch" | "pull" | "push" | "switch" | "delete";

const initial: GitState = { status: null, error: null, busy: null, message: "" };

export const useGit = create<GitState>(() => initial);

const set = useGit.setState;
const get = useGit.getState;

/** Identifies the latest status request or command, so that outdated results are dropped. */
let latest = 0;

/** The fetch that runs in the background, for the branch picker or by itself (see fetchInBackground). */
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

/**
 * Which of Pull, Push and Fetch can run now, as the status bar's buttons offer them: in a
 * repository whose status is known, while no other git command runs.
 */
export function gitMenuState() {
  const { status, error, busy } = get();
  const ready = !!useApp.getState().conn && !error && !busy && !!status?.repo;
  return {
    pull: ready && canPullFrom(status),
    push: ready && canPushTo(status),
    fetch: ready && status.hasRemote,
  };
}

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

/**
 * Runs one git command at a time and shows git's output if it fails, under `title`; without
 * one, it fails silently. Returns whether it worked.
 */
async function run(busy: GitCommand, title: string | null, command: (connId: string, root: string) => Promise<void>) {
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
  if (failure !== null && title !== null) {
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

/**
 * Deletes a local branch after asking, and again if it has commits that would be lost. Then offers to delete
 * the branch it was pushed to as well, if the remote still has it.
 */
export async function deleteBranch(name: string) {
  const sure = await confirmDialog(`Delete branch “${name}”?`, "The branch is deleted from this repository.", [
    { id: "delete", label: "Delete", danger: true },
    { id: "cancel", label: "Cancel" },
  ]);
  if (sure !== "delete") return;
  const deleted = await deleteLocal(name, false);
  if (!deleted) return;
  if (deleted.notMerged) {
    const force = await confirmDialog(
      `“${name}” is not fully merged`,
      "It has commits that are on no other branch. Deleting it loses them.",
      [
        { id: "delete", label: "Delete Anyway", danger: true },
        { id: "cancel", label: "Cancel" },
      ],
    );
    if (force !== "delete") return;
    return deleteBranchFinish(name, await deleteLocal(name, true));
  }
  return deleteBranchFinish(name, deleted);
}

async function deleteLocal(name: string, force: boolean) {
  let deleted: DeletedBranch | null = null;
  // Waits for a background fetch, which also looks at the remote branches.
  await run("delete", `Could not delete ${name}`, async (id, root) => {
    deleted = await settled().then(() => Git.DeleteBranch(id, root, name, force));
  });
  return deleted as DeletedBranch | null;
}

async function deleteBranchFinish(name: string, deleted: DeletedBranch | null) {
  if (!deleted || deleted.notMerged) return;
  toast(`Deleted ${name}`);
  const remote = deleted.remote;
  if (!remote) return;
  const where = `${remote.remote}/${remote.name}`;
  const choice = await confirmDialog(
    `Delete “${where}” too?`,
    `The branch still exists on ${remote.remote}. Deleting it there removes it for everyone who uses the remote.`,
    [
      { id: "delete", label: "Delete from Remote", danger: true },
      { id: "keep", label: "Keep" },
    ],
  );
  if (choice !== "delete") return;
  if (await run("delete", `Could not delete ${where}`, (id, root) => settled().then(() => Git.DeleteRemoteBranch(id, root, remote)))) {
    toast(`Deleted ${where}`);
  }
}

/** Deletes a tag after asking. Then offers to delete it from the remotes that still have it. */
export async function deleteTag(name: string) {
  const sure = await confirmDialog(`Delete tag “${name}”?`, "The tag is deleted from this repository.", [
    { id: "delete", label: "Delete", danger: true },
    { id: "cancel", label: "Cancel" },
  ]);
  if (sure !== "delete") return;
  let deleted: DeletedTag | null = null;
  // Waits for a background fetch, which can bring the tag back.
  await run("delete", `Could not delete ${name}`, async (id, root) => {
    deleted = await settled().then(() => Git.DeleteTag(id, root, name));
  });
  const remotes = (deleted as DeletedTag | null)?.remotes;
  if (!remotes) return;
  toast(`Deleted tag ${name}`);
  if (!remotes.length) return;
  const where = remotes.join(" and ");
  const choice = await confirmDialog(
    `Delete “${name}” from ${where} too?`,
    `The tag still exists on ${where}. Deleting it there removes it for everyone who uses the remote.`,
    [
      { id: "delete", label: "Delete from Remote", danger: true },
      { id: "keep", label: "Keep" },
    ],
  );
  if (choice !== "delete") return;
  const deleting = (id: string, root: string) =>
    settled().then(async () => {
      for (const remote of remotes) await Git.DeleteRemoteTag(id, root, remote, name);
    });
  if (await run("delete", `Could not delete ${name} from ${where}`, deleting)) toast(`Deleted tag ${name} from ${where}`);
}

export async function listBranches(): Promise<Branch[]> {
  const { conn } = useApp.getState();
  const { status } = get();
  if (!conn || !status?.repo) return [];
  return (await Git.Branches(conn.id, status.root)) ?? [];
}

/**
 * Fetches without holding up other commands, or waits for the fetch that already runs.
 * Returns false if there is nothing to fetch from or another command runs. Rejects if it
 * didn't work, e.g. offline.
 */
async function fetchInBackground(): Promise<boolean> {
  const { conn } = useApp.getState();
  const { status, busy } = get();
  if (!conn || !status?.repo || !status.hasRemote || busy) return false;
  if (!updating) {
    const fetching: Promise<void> = Git.Fetch(conn.id, status.root).finally(() => {
      // Another folder may have been opened, with a fetch of its own.
      if (updating === fetching) updating = null;
    });
    updating = fetching;
  }
  await updating;
  return true;
}

/**
 * Asks the remotes which branches they have now, and lists them again. Rejects if that
 * didn't work, e.g. offline.
 */
export async function updateBranches(): Promise<Branch[]> {
  if (await fetchInBackground()) void refreshStatus(); // commits to pull may have turned up
  return listBranches();
}

/** How often Auto-Pull and Auto-Fetch ask the remotes for news. */
export const AUTO_SYNC_MS = 3 * 60 * 1000;

/**
 * One round of Auto-Fetch and Auto-Pull. Nobody asked for it just now, so it fails silently:
 * the Fetch and Pull buttons tell why.
 */
async function autoSync() {
  try {
    if (!(await fetchInBackground())) return;
  } catch {
    return; // offline or without access
  }
  await refreshStatus();
  if (useApp.getState().autoPull) await fastForward();
}

/**
 * Brings in the commits fetched from the upstream branch, if that takes no merge or rebase
 * and no file in the repository has unsaved edits.
 */
async function fastForward() {
  const { status, error } = get();
  if (error || !status?.repo || !canPullFrom(status) || !status.behind || status.ahead) return;
  if (useApp.getState().files.some((f) => f.dirty && isInside(f.path, status.root))) return;
  if (!(await run("pull", null, (id, root) => settled().then(() => Git.FastForward(id, root))))) return;
  toast(`Pulled ${status.behind} ${status.behind === 1 ? "commit" : "commits"} from ${status.upstream}`);
}

/**
 * Fetches and pulls in the background while Auto-Fetch or Auto-Pull is on: right away, then
 * every AUTO_SYNC_MS. A hidden window waits until it shows again. Used once, by the status bar.
 */
export function useAutoSync() {
  const conn = useApp((s) => s.conn);
  const autoPull = useApp((s) => s.autoPull);
  const autoFetch = useApp((s) => s.autoFetch);
  /** Root of the repository, once it is known to have a remote. */
  const repo = useGit((s) => (s.status?.repo && s.status.hasRemote ? s.status.root : null));

  useEffect(() => {
    if (!conn || !repo || (!autoPull && !autoFetch)) return;
    let timer: number | undefined;
    let stopped = false;
    let waiting = false;
    const tick = async () => {
      waiting = document.hidden;
      if (waiting) return;
      await autoSync();
      if (!stopped) timer = window.setTimeout(tick, AUTO_SYNC_MS);
    };
    const onVisible = () => {
      if (waiting && !document.hidden) void tick();
    };
    document.addEventListener("visibilitychange", onVisible);
    void tick();
    return () => {
      stopped = true;
      window.clearTimeout(timer);
      document.removeEventListener("visibilitychange", onVisible);
    };
  }, [conn, repo, autoPull, autoFetch]);
}
