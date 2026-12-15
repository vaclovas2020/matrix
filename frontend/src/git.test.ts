import { act, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Git } from "./api";
import * as git from "./git";
import { useApp } from "./store";
import { change, deferred, gitStatus, openFileTab, remote } from "./test/fixtures";

vi.mock("./buffers");
vi.mock("./terminals");

const { useGit } = git;
const dialog = () => vi.waitUntil(() => useApp.getState().dialog);

beforeEach(() => {
  useApp.setState({ ...useApp.getInitialState(), conn: remote, root: "/repo" }, true);
  useGit.setState({ ...useGit.getInitialState(), status: gitStatus() }, true);
  vi.mocked(Git.Status).mockResolvedValue(gitStatus());
});

describe("what can be done", () => {
  it("sorts files into staged, changed and conflicted", () => {
    const st = gitStatus({
      files: [
        change("staged", { index: "M" }),
        change("both", { index: "M", worktree: "M" }),
        change("new", { worktree: "?" }),
        change("clash", { index: "U", worktree: "U", conflict: true }),
      ],
    });
    expect(git.stagedFiles(st).map((f) => f.path)).toEqual(["staged", "both"]);
    expect(git.changedFiles(st).map((f) => f.path)).toEqual(["both", "new"]);
    expect(git.conflictedFiles(st).map((f) => f.path)).toEqual(["clash"]);
    expect(git.stagedFiles(gitStatus({ files: null }))).toEqual([]);
  });

  it.each([
    ["nothing new", {}, false],
    ["commits to push", { ahead: 1 }, true],
    ["something to pull first", { ahead: 1, behind: 1 }, false],
    ["a branch to publish", { upstream: "" }, true],
    ["no remote to publish to", { upstream: "", hasRemote: false }, false],
    ["a detached HEAD", { branch: "", ahead: 1 }, false],
    ["no commits yet", { commit: "", upstream: "" }, false],
  ])("canPushTo with %s", (_name, over, want) => expect(git.canPushTo(gitStatus(over))).toBe(want));

  it("can't pull without an upstream or during a merge", () => {
    expect(git.canPullFrom(gitStatus())).toBe(true);
    expect(git.canPullFrom(gitStatus({ upstream: "" }))).toBe(false);
    expect(git.canPullFrom(gitStatus({ operation: "merge" }))).toBe(false);
  });

  it("offers Pull, Push and Fetch in the Git menu as the status bar does", () => {
    expect(git.gitMenuState()).toEqual({ pull: true, push: false, fetch: true });
    useGit.setState({ status: gitStatus({ ahead: 1 }) });
    expect(git.gitMenuState()).toEqual({ pull: true, push: true, fetch: true });
    useGit.setState({ status: gitStatus({ upstream: "", hasRemote: false }) });
    expect(git.gitMenuState()).toEqual({ pull: false, push: false, fetch: false });
  });

  it.each([
    ["while another command runs", () => useGit.setState({ busy: "commit" })],
    ["when the status can't be read", () => useGit.setState({ error: "not a repository" })],
    ["before the status is known", () => useGit.setState({ status: null })],
    ["outside a repository", () => useGit.setState({ status: gitStatus({ repo: false }) })],
    ["without a connection", () => useApp.setState({ conn: null })],
  ])("offers nothing in the Git menu %s", (_name, arrange) => {
    useGit.setState({ status: gitStatus({ ahead: 1 }) });
    arrange();
    expect(git.gitMenuState()).toEqual({ pull: false, push: false, fetch: false });
  });
});

describe("refreshStatus", () => {
  it("drops an answer that a newer one has overtaken", async () => {
    let finishFirst!: (s: ReturnType<typeof gitStatus>) => void;
    const first = new Promise<ReturnType<typeof gitStatus>>((resolve) => (finishFirst = resolve));
    vi.mocked(Git.Status)
      .mockReturnValueOnce(first as ReturnType<typeof Git.Status>)
      .mockResolvedValueOnce(gitStatus({ branch: "new" }));
    const slow = git.refreshStatus();
    await git.refreshStatus();
    finishFirst(gitStatus({ branch: "old" }));
    await slow;
    expect(useGit.getState().status?.branch).toBe("new");
  });

  it("forgets the repository when another folder is opened", () => {
    useGit.setState({ message: "draft" });
    useApp.setState({ root: "/other" });
    expect(useGit.getState()).toMatchObject({ status: null, message: "" });
  });
});

describe("commit", () => {
  it.each([
    ["everything when nothing is staged", [change("a", { worktree: "M" })], "", true],
    ["only what is staged", [change("a", { index: "M" }), change("b", { worktree: "M" })], "", false],
    ["only what is staged while merging", [change("a", { worktree: "M" })], "merge", false],
  ])("commits %s", async (_name, files, operation, all) => {
    useGit.setState({ status: gitStatus({ files, operation }), message: "fix" });
    await git.commit();
    expect(Git.Commit).toHaveBeenCalledWith("c1", "/repo", "fix", all);
    expect(useGit.getState()).toMatchObject({ message: "", busy: null });
    expect(useApp.getState().toast?.text).toBe("Committed to main");
  });

  it("keeps the message and shows git's output on failure", async () => {
    useGit.setState({ message: "fix" });
    vi.mocked(Git.Commit).mockRejectedValue(new Error("hook declined"));
    await git.commit();
    expect(await dialog()).toMatchObject({ title: "Commit failed", detail: "hook declined" });
    expect(useGit.getState()).toMatchObject({ message: "fix", busy: null });
  });

  it("asks about unsaved files in the repository and stops if cancelled", async () => {
    useApp.setState({ files: [openFileTab("/repo/a", { dirty: true }), openFileTab("/elsewhere/b", { dirty: true })] });
    const committing = git.commit();
    const d = await dialog();
    expect(d).toMatchObject({ title: "Unsaved changes", detail: "/repo/a" });
    d.resolve("cancel");
    await committing;
    expect(Git.Commit).not.toHaveBeenCalled();
  });
});

describe("fetching", () => {
  it("shows why it failed", async () => {
    vi.mocked(Git.Fetch).mockRejectedValue(new Error("could not resolve host"));
    await git.fetchRemote();
    expect(await dialog()).toMatchObject({ title: "Fetch failed", detail: "could not resolve host" });
    expect(useApp.getState().toast).toBeNull();
  });

  it.each([
    ["pulling", git.pull, Git.Pull],
    ["pushing", git.push, Git.Push],
  ])("%s waits for a fetch in the background", async (_name, action, call) => {
    const { promise, reject } = deferred();
    vi.mocked(Git.Fetch).mockReturnValue(promise as ReturnType<typeof Git.Fetch>);
    const updating = git.updateBranches().catch(() => "failed");
    const acting = action();
    await vi.waitFor(() => expect(useGit.getState().busy).not.toBeNull());
    expect(call).not.toHaveBeenCalled();
    // Also goes on if the fetch fails.
    reject(new Error("offline"));
    await acting;
    expect(call).toHaveBeenCalledWith("c1", "/repo");
    expect(await updating).toBe("failed");
  });
});

describe("Auto-Fetch and Auto-Pull", () => {
  /** Opens the status bar's hook and lets the first round finish. */
  const start = async (settings: { autoFetch?: boolean; autoPull?: boolean }) => {
    useApp.setState(settings);
    const hook = renderHook(() => git.useAutoSync());
    await pass(0);
    return hook;
  };
  const pass = (ms: number) => act(() => vi.advanceTimersByTimeAsync(ms));
  const behind = (over = {}) => vi.mocked(Git.Status).mockResolvedValue(gitStatus({ behind: 3, ...over }));

  beforeEach(() => vi.useFakeTimers());
  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it("do nothing while both are off", async () => {
    await start({});
    await pass(git.AUTO_SYNC_MS);
    expect(Git.Fetch).not.toHaveBeenCalled();
  });

  it("fetch right away and then regularly, until turned off", async () => {
    behind();
    await start({ autoFetch: true });
    expect(Git.Fetch).toHaveBeenCalledExactlyOnceWith("c1", "/repo");
    expect(useGit.getState().status?.behind).toBe(3);
    await pass(git.AUTO_SYNC_MS);
    expect(Git.Fetch).toHaveBeenCalledTimes(2);
    expect(Git.FastForward).not.toHaveBeenCalled();

    act(() => useApp.setState({ autoFetch: false }));
    await pass(git.AUTO_SYNC_MS * 2);
    expect(Git.Fetch).toHaveBeenCalledTimes(2);
  });

  it("pull what was fetched", async () => {
    behind();
    vi.mocked(Git.FastForward).mockImplementation((async () => void vi.mocked(Git.Status).mockResolvedValue(gitStatus())) as never);
    const { treeVersion } = useApp.getState();
    await start({ autoPull: true });
    expect(Git.Fetch).toHaveBeenCalledOnce();
    expect(Git.FastForward).toHaveBeenCalledExactlyOnceWith("c1", "/repo");
    expect(Git.Pull).not.toHaveBeenCalled();
    expect(useApp.getState().toast?.text).toBe("Pulled 3 commits from origin/main");
    expect(useApp.getState().treeVersion).not.toBe(treeVersion);
    expect(useGit.getState()).toMatchObject({ busy: null, status: { behind: 0 } });
  });

  it("count a single commit as one", async () => {
    behind({ behind: 1 });
    await start({ autoPull: true });
    expect(useApp.getState().toast?.text).toBe("Pulled 1 commit from origin/main");
  });

  it.each([
    ["nothing is new", () => behind({ behind: 0 })],
    ["the branch has commits of its own", () => behind({ ahead: 1 })],
    ["a merge is in progress", () => behind({ operation: "merge" })],
    ["the status can't be read", () => vi.mocked(Git.Status).mockRejectedValue(new Error("gone"))],
    ["a file has unsaved edits", () => useApp.setState({ files: [openFileTab("/repo/a", { dirty: true })] })],
  ])("don't pull when %s", async (_name, arrange) => {
    behind();
    arrange();
    await start({ autoPull: true });
    expect(Git.Fetch).toHaveBeenCalledOnce();
    expect(Git.FastForward).not.toHaveBeenCalled();
  });

  it("wait while another command runs", async () => {
    behind();
    useGit.setState({ busy: "commit" });
    await start({ autoPull: true });
    expect(Git.Fetch).not.toHaveBeenCalled();
    useGit.setState({ busy: null });
    await pass(git.AUTO_SYNC_MS);
    expect(Git.FastForward).toHaveBeenCalledOnce();
  });

  it.each([
    ["fetching", Git.Fetch],
    ["pulling", Git.FastForward],
  ])("say nothing when %s fails, and try again later", async (_name, call) => {
    behind();
    vi.mocked(call).mockRejectedValueOnce(new Error("no"));
    await start({ autoPull: true });
    expect(call).toHaveBeenCalledOnce();
    expect(useApp.getState()).toMatchObject({ dialog: null, toast: null });
    expect(useGit.getState().busy).toBeNull();
    await pass(git.AUTO_SYNC_MS);
    expect(call).toHaveBeenCalledTimes(2);
    expect(useApp.getState().toast?.text).toBe("Pulled 3 commits from origin/main");
  });

  it("wait for a hidden window to show again", async () => {
    const hidden = vi.spyOn(document, "hidden", "get").mockReturnValue(true);
    const { unmount } = await start({ autoFetch: true });
    await pass(git.AUTO_SYNC_MS);
    expect(Git.Fetch).not.toHaveBeenCalled();
    hidden.mockReturnValue(false);
    document.dispatchEvent(new Event("visibilitychange"));
    await pass(0);
    expect(Git.Fetch).toHaveBeenCalledOnce();
    unmount();
    await pass(git.AUTO_SYNC_MS);
    expect(Git.Fetch).toHaveBeenCalledOnce();
  });

  it("need a remote", async () => {
    useGit.setState({ status: gitStatus({ upstream: "", hasRemote: false }) });
    await start({ autoFetch: true });
    expect(Git.Fetch).not.toHaveBeenCalled();
  });
});

describe("staging", () => {
  it("stages both paths of a renamed file", async () => {
    await git.stage(change("new", { origPath: "old", worktree: "R" }));
    expect(Git.Stage).toHaveBeenCalledWith("c1", "/repo", ["old", "new"]);
  });

  it("asks before marking a conflict as resolved", async () => {
    const staging = git.stage(change("clash", { conflict: true }));
    (await dialog()).resolve("cancel");
    await staging;
    expect(Git.Stage).not.toHaveBeenCalled();
  });

  it("runs one command at a time", async () => {
    useGit.setState({ busy: "pull" });
    await git.stage();
    expect(Git.Stage).not.toHaveBeenCalled();
  });
});

describe("deleting a tag", () => {
  const answer = async (title: string, id: string) => {
    const d = await dialog();
    expect(d.title).toBe(title);
    d.resolve(id);
  };

  it("asks first, and does nothing if cancelled", async () => {
    const deleting = git.deleteTag("v1");
    await answer("Delete tag “v1”?", "cancel");
    await deleting;
    expect(Git.DeleteTag).not.toHaveBeenCalled();
  });

  it("offers to delete the tag from the remotes that have it", async () => {
    vi.mocked(Git.DeleteTag).mockResolvedValue({ remotes: ["origin", "fork"] });
    const deleting = git.deleteTag("v1");
    await answer("Delete tag “v1”?", "delete");
    await answer("Delete “v1” from origin and fork too?", "delete");
    await deleting;
    expect(Git.DeleteTag).toHaveBeenCalledExactlyOnceWith("c1", "/repo", "v1");
    expect(vi.mocked(Git.DeleteRemoteTag).mock.calls).toEqual([
      ["c1", "/repo", "origin", "v1"],
      ["c1", "/repo", "fork", "v1"],
    ]);
  });

  it("keeps the remote tag if asked to", async () => {
    vi.mocked(Git.DeleteTag).mockResolvedValue({ remotes: ["origin"] });
    const deleting = git.deleteTag("v1");
    await answer("Delete tag “v1”?", "delete");
    await answer("Delete “v1” from origin too?", "keep");
    await deleting;
    expect(Git.DeleteRemoteTag).not.toHaveBeenCalled();
  });

  it("doesn't ask about remotes that don't have the tag", async () => {
    vi.mocked(Git.DeleteTag).mockResolvedValue({ remotes: [] });
    const deleting = git.deleteTag("v1");
    await answer("Delete tag “v1”?", "delete");
    await deleting;
    expect(useApp.getState().dialog).toBeNull();
    expect(Git.DeleteRemoteTag).not.toHaveBeenCalled();
  });

  it("shows why it failed", async () => {
    vi.mocked(Git.DeleteTag).mockRejectedValue(new Error("tag 'v1' not found."));
    const deleting = git.deleteTag("v1");
    await answer("Delete tag “v1”?", "delete");
    expect(await dialog()).toMatchObject({ title: "Could not delete v1", detail: "tag 'v1' not found." });
    await deleting;
    expect(Git.DeleteRemoteTag).not.toHaveBeenCalled();
  });
});

describe("deleting a branch", () => {
  const answer = async (title: string, id: string) => {
    const d = await dialog();
    expect(d.title).toBe(title);
    d.resolve(id);
  };
  const origin = { remote: "origin", name: "topic" };

  it("asks first, and does nothing if cancelled", async () => {
    const deleting = git.deleteBranch("topic");
    await answer("Delete branch “topic”?", "cancel");
    await deleting;
    expect(Git.DeleteBranch).not.toHaveBeenCalled();
  });

  it("offers to delete the branch from the remote too", async () => {
    vi.mocked(Git.DeleteBranch).mockResolvedValue({ notMerged: false, remote: origin });
    const deleting = git.deleteBranch("topic");
    await answer("Delete branch “topic”?", "delete");
    await answer("Delete “origin/topic” too?", "delete");
    await deleting;
    expect(Git.DeleteBranch).toHaveBeenCalledExactlyOnceWith("c1", "/repo", "topic", false);
    expect(Git.DeleteRemoteBranch).toHaveBeenCalledWith("c1", "/repo", origin);
  });

  it("keeps the remote branch if asked to", async () => {
    vi.mocked(Git.DeleteBranch).mockResolvedValue({ notMerged: false, remote: origin });
    const deleting = git.deleteBranch("topic");
    await answer("Delete branch “topic”?", "delete");
    await answer("Delete “origin/topic” too?", "keep");
    await deleting;
    expect(Git.DeleteRemoteBranch).not.toHaveBeenCalled();
  });

  it("doesn't ask about the remote when it no longer has the branch", async () => {
    vi.mocked(Git.DeleteBranch).mockResolvedValue({ notMerged: false, remote: null });
    const deleting = git.deleteBranch("topic");
    await answer("Delete branch “topic”?", "delete");
    await deleting;
    expect(useApp.getState().dialog).toBeNull();
    expect(Git.DeleteRemoteBranch).not.toHaveBeenCalled();
  });

  it("asks again before losing commits", async () => {
    vi.mocked(Git.DeleteBranch)
      .mockResolvedValueOnce({ notMerged: true, remote: null })
      .mockResolvedValueOnce({ notMerged: false, remote: origin });
    const deleting = git.deleteBranch("topic");
    await answer("Delete branch “topic”?", "delete");
    await answer("“topic” is not fully merged", "delete");
    await answer("Delete “origin/topic” too?", "keep");
    await deleting;
    expect(vi.mocked(Git.DeleteBranch).mock.calls).toEqual([
      ["c1", "/repo", "topic", false],
      ["c1", "/repo", "topic", true],
    ]);
  });

  it("keeps an unmerged branch if cancelled", async () => {
    vi.mocked(Git.DeleteBranch).mockResolvedValue({ notMerged: true, remote: null });
    const deleting = git.deleteBranch("topic");
    await answer("Delete branch “topic”?", "delete");
    await answer("“topic” is not fully merged", "cancel");
    await deleting;
    expect(Git.DeleteBranch).toHaveBeenCalledOnce();
  });

  it("shows why it failed", async () => {
    vi.mocked(Git.DeleteBranch).mockRejectedValue(new Error("branch is checked out"));
    const deleting = git.deleteBranch("topic");
    await answer("Delete branch “topic”?", "delete");
    expect(await dialog()).toMatchObject({ title: "Could not delete topic", detail: "branch is checked out" });
    await deleting;
  });
});
