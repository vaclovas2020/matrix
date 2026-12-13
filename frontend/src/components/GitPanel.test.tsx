import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, expect, it, vi } from "vitest";
import { FS, Git, type GitStatus } from "../api";
import { useGit } from "../git";
import { useApp } from "../store";
import { change, content, gitStatus, remote } from "../test/fixtures";
import { GitPanel } from "./GitPanel";

vi.mock("../buffers");

function show(over: Partial<GitStatus>) {
  const status = gitStatus(over);
  useGit.setState({ status });
  vi.mocked(Git.Status).mockResolvedValue(status);
  render(<GitPanel />);
  return userEvent.setup();
}

beforeEach(() => {
  useApp.setState({ ...useApp.getInitialState(), conn: remote, root: "/repo" }, true);
  useGit.setState(useGit.getInitialState(), true);
});

it("needs a message to commit, and ⌘↩ commits", async () => {
  const user = show({ files: [change("a.txt", { worktree: "M" })] });
  const button = screen.getByRole("button", { name: "Commit All" });
  expect(button).toBeDisabled();
  await user.type(screen.getByRole("textbox"), "fix it");
  expect(button).toBeEnabled();
  await user.keyboard("{Meta>}{Enter}{/Meta}");
  expect(Git.Commit).toHaveBeenCalledWith("c1", "/repo", "fix it", true);
});

it("groups files, and stages or unstages single ones", async () => {
  const user = show({ files: [change("src/a.txt", { index: "A" }), change("b.txt", { worktree: "?" })] });
  expect(screen.getByText("Staged (1)")).toBeInTheDocument();
  // Each with the icon of its kind.
  expect(screen.getByText("a.txt").previousElementSibling).toHaveAttribute("data-icon", "fileText");
  expect(screen.getByText("b.txt").previousElementSibling).toHaveAttribute("data-icon", "fileText");
  expect(screen.getByText("Changes (1)")).toBeInTheDocument();
  expect(screen.getByRole("button", { name: "Commit" })).toBeInTheDocument();

  await user.click(within(screen.getByTitle(/^b\.txt — Untracked/)).getByRole("button", { name: "Stage" }));
  expect(Git.Stage).toHaveBeenCalledWith("c1", "/repo", ["b.txt"]);
  await user.click(within(screen.getByTitle(/^src\/a\.txt — Added/)).getByRole("button", { name: "Unstage" }));
  expect(Git.Unstage).toHaveBeenCalledWith("c1", "/repo", ["src/a.txt"]);
});

it("shows the changes of a file clicked, staged or not, and opens a conflicted one", async () => {
  vi.mocked(FS.ReadFile).mockResolvedValue(content("text"));
  const user = show({
    files: [
      change("src/a.txt", { index: "M", worktree: "M" }),
      change("new.txt", { origPath: "old.txt", index: "R" }),
      change("clash", { index: "U", worktree: "U", conflict: true }),
    ],
  });
  const diff = (staged: boolean, path: string, status: string, origPath = "") => ({
    key: `diff:${staged ? "staged" : "changes"}:${path}`,
    root: "/repo",
    file: { path, origPath, status },
    commit: null,
    staged,
  });

  const [stagedRow, changedRow] = screen.getAllByTitle(/^src\/a\.txt — Modified/);
  await user.click(stagedRow);
  await user.click(changedRow);
  await user.click(screen.getByTitle(/^old\.txt → new\.txt — Renamed/));
  expect(useApp.getState().diffs).toEqual([diff(true, "src/a.txt", "M"), diff(false, "src/a.txt", "M"), diff(true, "new.txt", "R", "old.txt")]);
  expect(changedRow).not.toHaveClass("bg-selected");

  await user.click(within(changedRow).getByRole("button", { name: "Open the file" }));
  await vi.waitFor(() => expect(useApp.getState().active).toBe("/repo/src/a.txt"));
  await user.click(screen.getByTitle(/^clash — Conflict/));
  await vi.waitFor(() => expect(useApp.getState().active).toBe("/repo/clash"));
  expect(useApp.getState().diffs).toHaveLength(3);
});

it("doesn't commit or stage everything while there are conflicts", () => {
  show({
    operation: "merge",
    files: [change("clash", { index: "U", worktree: "U", conflict: true }), change("b", { worktree: "M" })],
  });
  expect(screen.getByText(/The merge has conflicts/)).toBeInTheDocument();
  expect(screen.getByRole("button", { name: "Commit" })).toBeDisabled();
  expect(screen.queryByRole("button", { name: "Stage all" })).not.toBeInTheDocument();
});

it("lists at most 500 files per group", () => {
  show({ files: Array.from({ length: 502 }, (_, i) => change(`f${i}`, { worktree: "?" })) });
  expect(screen.getAllByTitle(/Untracked/)).toHaveLength(500);
  expect(screen.getByText("…and 2 more")).toBeInTheDocument();
});

it.each([
  ["no folder is open", () => useApp.setState({ root: null }), "Open a folder to use Git."],
  ["the folder isn't a repository", () => useGit.setState({ status: gitStatus({ repo: false }) }), "This folder is not in a Git repository."],
  ["git can't be run", () => useGit.setState({ error: "git: not found" }), "git: not found"],
  ["the status isn't known yet", () => {}, "Loading…"],
])("explains when %s", (_name, arrange, text) => {
  arrange();
  render(<GitPanel />);
  expect(screen.getByText(text)).toBeInTheDocument();
});
