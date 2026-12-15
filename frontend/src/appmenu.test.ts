import { beforeEach, expect, it, vi } from "vitest";
import { Windows } from "./api";
import { useGit } from "./git";
import { useApp } from "./store";
import { gitStatus, remote } from "./test/fixtures";
import { emit } from "./test/wails-runtime";

vi.mock("./buffers");
vi.mock("./terminals");

const edits = vi.hoisted(() => ({ state: { undo: false, redo: false, find: false }, changed: null as null | (() => void) }));

vi.mock("./edit", () => ({
  editState: () => edits.state,
  watchEdits: (cb: () => void) => (edits.changed = cb),
}));

vi.mock("./git", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./git")>()),
  pull: vi.fn<() => Promise<void>>(async () => {}),
  push: vi.fn<() => Promise<void>>(async () => {}),
  fetchRemote: vi.fn<() => Promise<void>>(async () => {}),
}));

// The module tells Go its state as soon as it loads, which can be before setup.ts makes
// the Go methods answer.
vi.mocked(Windows.SetMenuState).mockResolvedValue(undefined);
const { menuState, reportMenuState } = await import("./appmenu");
const git = await import("./git");

const nothing = { undo: false, redo: false, find: false, pull: false, push: false, fetch: false, autoPull: false, autoFetch: false };
const settle = () => new Promise((r) => setTimeout(r, 10));

beforeEach(async () => {
  useApp.setState(useApp.getInitialState(), true);
  useGit.setState(useGit.getInitialState(), true);
  edits.state = { undo: false, redo: false, find: false };
  // Back to what Go was told at first.
  reportMenuState();
  await settle();
  vi.mocked(Windows.SetMenuState).mockClear();
});

it("combines the Edit menu's state with the Git menu's", () => {
  edits.state = { undo: true, redo: false, find: true };
  expect(menuState()).toEqual({ ...nothing, undo: true, find: true });
});

it("tells Go once things settle, and only when the state changed", async () => {
  edits.state = { undo: true, redo: false, find: true };
  edits.changed!();
  edits.changed!();
  await vi.waitFor(() => expect(Windows.SetMenuState).toHaveBeenCalledOnce());
  expect(Windows.SetMenuState).toHaveBeenLastCalledWith({ ...nothing, undo: true, find: true });

  edits.changed!(); // nothing new
  await settle();
  expect(Windows.SetMenuState).toHaveBeenCalledOnce();
});

it("tells Go when the repository's status or the connection changes", async () => {
  useApp.setState({ conn: remote });
  useGit.setState({ status: gitStatus({ ahead: 1 }) });
  await vi.waitFor(() => expect(Windows.SetMenuState).toHaveBeenLastCalledWith({ ...nothing, pull: true, push: true, fetch: true }));
  useApp.setState({ conn: null });
  await vi.waitFor(() => expect(Windows.SetMenuState).toHaveBeenLastCalledWith(nothing));
});

it("turns Auto-Pull and Auto-Fetch on and off, and tells Go whether they are checked", async () => {
  await emit("menu:auto-pull", true);
  expect(useApp.getState()).toMatchObject({ autoPull: true, autoFetch: false });
  await vi.waitFor(() => expect(Windows.SetMenuState).toHaveBeenLastCalledWith({ ...nothing, autoPull: true }));
  await emit("menu:auto-fetch", true);
  await emit("menu:auto-pull", false);
  expect(useApp.getState()).toMatchObject({ autoPull: false, autoFetch: true });
  await vi.waitFor(() => expect(Windows.SetMenuState).toHaveBeenLastCalledWith({ ...nothing, autoFetch: true }));
});

it("tries again after Go didn't answer", async () => {
  vi.mocked(Windows.SetMenuState).mockRejectedValueOnce(new Error("no backend"));
  edits.state = { undo: true, redo: false, find: false };
  edits.changed!();
  await vi.waitFor(() => expect(Windows.SetMenuState).toHaveBeenCalledOnce());
  await settle();
  edits.changed!();
  await vi.waitFor(() => expect(Windows.SetMenuState).toHaveBeenCalledTimes(2));
});

it("runs the Git menu's items", async () => {
  await emit("menu:pull");
  await emit("menu:push");
  await emit("menu:fetch");
  expect(git.pull).toHaveBeenCalledOnce();
  expect(git.push).toHaveBeenCalledOnce();
  expect(git.fetchRemote).toHaveBeenCalledOnce();
});
