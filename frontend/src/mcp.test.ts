import { act, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { FS, Git, MCP } from "./api";
import * as buffers from "./buffers";
import { CHANGES_MS, useMcpRefresh } from "./mcp";
import { useApp } from "./store";
import { content, gitStatus, openFileTab, remote } from "./test/fixtures";

vi.mock("./buffers");
vi.mock("./terminals");

const pass = (ms: number) => act(() => vi.advanceTimersByTimeAsync(ms));
const answer = (cursor: string, changed: boolean) => vi.mocked(MCP.Changes).mockResolvedValue({ cursor, changed });

const start = async () => {
  const hook = renderHook(() => useMcpRefresh());
  await pass(0);
  return hook;
};

beforeEach(() => {
  vi.useFakeTimers();
  useApp.setState(useApp.getInitialState(), true);
  useApp.setState({ conn: remote, root: "/repo" });
  vi.mocked(Git.Status).mockResolvedValue(gitStatus());
  answer("1:0", false);
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

it("shows changes to files that have no unsaved edits, and in the tree and git status", async () => {
  useApp.setState({ files: [openFileTab("/repo/a"), openFileTab("/repo/mine", { dirty: true })] });
  vi.mocked(buffers.snapshot).mockReturnValue({ content: "old", version: 1 });
  vi.mocked(FS.ReadFile).mockResolvedValue(content("new", { mtime: 2 }));
  await start();
  const { treeVersion } = useApp.getState();
  await pass(CHANGES_MS);
  // Nothing changed so far.
  expect(FS.ReadFile).not.toHaveBeenCalled();
  expect(useApp.getState().treeVersion).toBe(treeVersion);

  answer("1:50", true);
  await pass(CHANGES_MS);
  expect(MCP.Changes).toHaveBeenLastCalledWith("c1", "/repo", "1:0");
  expect(buffers.replaceContent).toHaveBeenCalledExactlyOnceWith("/repo/a", "new");
  expect(useApp.getState().files).toMatchObject([{ path: "/repo/a", mtime: 2 }, { path: "/repo/mine", mtime: 1, dirty: true }]);
  expect(useApp.getState().treeVersion).not.toBe(treeVersion);
  expect(Git.Status).toHaveBeenCalledWith("c1", "/repo");

  answer("1:50", false);
  await pass(CHANGES_MS);
  expect(MCP.Changes).toHaveBeenLastCalledWith("c1", "/repo", "1:50");
});

it("closes the tab of a file that was deleted", async () => {
  useApp.setState({ files: [openFileTab("/repo/a")], active: "/repo/a" });
  vi.mocked(FS.ReadFile).mockRejectedValue(new Error("no such file or directory"));
  answer("1:50", true);
  await start();
  expect(useApp.getState().files).toEqual([]);
});

it("goes on from the same place after a check that failed", async () => {
  await start();
  vi.mocked(MCP.Changes).mockRejectedValue(new Error("timeout"));
  await pass(CHANGES_MS);
  answer("1:9", false);
  await pass(CHANGES_MS);
  expect(MCP.Changes).toHaveBeenCalledTimes(3);
  expect(MCP.Changes).toHaveBeenLastCalledWith("c1", "/repo", "1:0");
});

it("starts anew in another folder, and stops without one", async () => {
  await start();
  act(() => useApp.setState({ root: "/other" }));
  await pass(0);
  expect(MCP.Changes).toHaveBeenLastCalledWith("c1", "/other", "");
  act(() => useApp.setState({ conn: null }));
  await pass(CHANGES_MS * 3);
  expect(MCP.Changes).toHaveBeenCalledTimes(2);
});

it("waits while the window is hidden", async () => {
  await start();
  const hidden = vi.spyOn(document, "hidden", "get").mockReturnValue(true);
  await pass(CHANGES_MS * 3);
  expect(MCP.Changes).toHaveBeenCalledTimes(1);
  hidden.mockReturnValue(false);
  await pass(CHANGES_MS);
  expect(MCP.Changes).toHaveBeenCalledTimes(2);
});
