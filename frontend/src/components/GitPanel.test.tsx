import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, expect, it, vi } from "vitest";
import { Git, type GitStatus } from "../api";
import { useGit } from "../git";
import { useApp } from "../store";
import { change, gitStatus, remote } from "../test/fixtures";
import { GitPanel } from "./GitPanel";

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
  expect(screen.getByText("Changes (1)")).toBeInTheDocument();
  expect(screen.getByRole("button", { name: "Commit" })).toBeInTheDocument();

  await user.click(within(screen.getByTitle("b.txt — Untracked")).getByRole("button", { name: "Stage" }));
  expect(Git.Stage).toHaveBeenCalledWith("c1", "/repo", ["b.txt"]);
  await user.click(within(screen.getByTitle("src/a.txt — Added")).getByRole("button", { name: "Unstage" }));
  expect(Git.Unstage).toHaveBeenCalledWith("c1", "/repo", ["src/a.txt"]);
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
