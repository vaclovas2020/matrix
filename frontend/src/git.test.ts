import { beforeEach, describe, expect, it, vi } from "vitest";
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
