import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { FS, SSH, Term } from "./api";
import * as buffers from "./buffers";
import * as diffs from "./diffs";
import * as store from "./store";
import * as terminals from "./terminals";
import { content, openFileTab, remote, target, termTab } from "./test/fixtures";

vi.mock("./buffers");
vi.mock("./diffs");
vi.mock("./terminals");

const { useApp } = store;
const state = useApp.getState;

/** Clicks a button of the open dialog (null = dismiss it) once it appears. */
async function answer(id: string | null) {
  const dialog = await vi.waitUntil(() => state().dialog);
  if (dialog.kind === "confirm" && id && !dialog.buttons.some((b) => b.id === id)) throw new Error(`no button ${id}`);
  dialog.resolve(id);
}

beforeEach(() => {
  vi.resetAllMocks();
  for (const fn of [SSH.Disconnect, Term.Close, Term.Open]) vi.mocked(fn).mockResolvedValue(undefined);
  vi.mocked(terminals.create).mockReturnValue({ cols: 80, rows: 24 });
  vi.mocked(buffers.snapshot).mockReturnValue({ content: "text", version: 7 });
  useApp.setState({ ...useApp.getInitialState(), conn: remote, target, root: "/repo" }, true);
});

describe("opening files", () => {
  it("adds a tab and makes it current", async () => {
    vi.mocked(FS.ReadFile).mockResolvedValue(content("hi", { mtime: 5 }));
    await store.openFile("/repo/a.txt");
    expect(FS.ReadFile).toHaveBeenCalledWith("c1", "/repo/a.txt");
    expect(state().files).toEqual([{ path: "/repo/a.txt", name: "a.txt", mtime: 5, dirty: false, notice: undefined }]);
    expect(state().active).toBe("/repo/a.txt");
  });

  it("shows an image rather than editing it", async () => {
    vi.mocked(FS.ReadFile).mockResolvedValue(content("", { mtime: 5, size: 2048, image: true }));
    await store.openFile("/repo/logo.png");
    expect(state().files).toEqual([{ path: "/repo/logo.png", name: "logo.png", mtime: 5, dirty: false, image: { size: 2048 } }]);
    expect(buffers.create).not.toHaveBeenCalled();
    expect(store.isEditable(state().files[0])).toBe(false);
    expect(await store.saveFile("/repo/logo.png")).toBe(false);
    expect(FS.WriteFile).not.toHaveBeenCalled();
  });

  it("only switches to a file that is already open", async () => {
    useApp.setState({ files: [openFileTab("/repo/a.txt"), openFileTab("/repo/b.txt")], active: "/repo/b.txt" });
    await store.openFile("/repo/a.txt");
    expect(FS.ReadFile).not.toHaveBeenCalled();
    expect(state().active).toBe("/repo/a.txt");
  });

  it.each([
    [{ binary: true }, /binary/],
    [{ tooLarge: true, size: 12 * 1048576 }, /too large to edit \(12\.0 MB\)/],
  ])("shows a notice instead of an editor for %o", async (over, notice) => {
    vi.mocked(FS.ReadFile).mockResolvedValue(content("", over));
    await store.openFile("/repo/x");
    expect(state().files[0].notice).toMatch(notice);
    expect(buffers.create).not.toHaveBeenCalled();
  });

  it("ignores the file if the workspace was switched meanwhile", async () => {
    vi.mocked(FS.ReadFile).mockImplementation((async () => {
      useApp.setState({ conn: { ...remote, id: "c2" } });
      return content("hi");
    }) as unknown as typeof FS.ReadFile);
    await store.openFile("/repo/a.txt");
    expect(state().files).toEqual([]);
  });

  it("reports a file that can't be read", async () => {
    vi.mocked(FS.ReadFile).mockRejectedValue(new Error("permission denied"));
    await store.openFile("/repo/a.txt");
    expect(state().files).toEqual([]);
    expect(state().toast).toMatchObject({ text: "Cannot open a.txt: permission denied", error: true });
  });
});

describe("saving", () => {
  const path = "/repo/a.txt";
  beforeEach(() => useApp.setState({ files: [openFileTab(path, { mtime: 5, dirty: true })], active: path }));

  it("writes the text and clears the dirty marker", async () => {
    vi.mocked(FS.WriteFile).mockResolvedValue({ mtime: 9, conflict: false });
    vi.mocked(buffers.isDirty).mockReturnValue(false);
    expect(await store.saveFile()).toBe(true);
    expect(FS.WriteFile).toHaveBeenCalledWith("c1", path, "text", 5);
    expect(buffers.markSaved).toHaveBeenCalledWith(path, 7);
    expect(state().files[0]).toMatchObject({ mtime: 9, dirty: false });
  });

  it("overwrites a file that changed on the server only after asking", async () => {
    vi.mocked(FS.WriteFile).mockResolvedValueOnce({ mtime: 0, conflict: true }).mockResolvedValueOnce({ mtime: 9, conflict: false });
    const saving = store.saveFile();
    await answer("overwrite");
    expect(await saving).toBe(true);
    expect(FS.WriteFile).toHaveBeenCalledTimes(2);
    expect(FS.WriteFile).toHaveBeenLastCalledWith("c1", path, "text", 0);
  });

  it("leaves everything alone when a conflict is cancelled", async () => {
    vi.mocked(FS.WriteFile).mockResolvedValue({ mtime: 0, conflict: true });
    const saving = store.saveFile();
    await answer("cancel");
    expect(await saving).toBe(false);
    expect(FS.WriteFile).toHaveBeenCalledTimes(1);
    expect(state().files[0]).toMatchObject({ mtime: 5, dirty: true });
  });

  it("can't save while disconnected", async () => {
    useApp.setState({ conn: null });
    expect(await store.saveFile()).toBe(false);
    expect(FS.WriteFile).not.toHaveBeenCalled();
    expect(state().files[0].dirty).toBe(true);
  });
});

describe("auto-save", () => {
  const path = "/repo/a.txt";
  /** Edits the open file: reports it dirty (or clean again) as its buffer does. */
  let edit: (dirty?: boolean) => void;

  beforeEach(async () => {
    vi.useFakeTimers();
    vi.mocked(FS.ReadFile).mockResolvedValue(content("hi", { mtime: 5 }));
    vi.mocked(FS.WriteFile).mockResolvedValue({ mtime: 9, conflict: false });
    vi.mocked(buffers.isDirty).mockReturnValue(false);
    await store.openFile(path);
    const onDirty = vi.mocked(buffers.create).mock.calls[0][2];
    edit = (dirty = true) => onDirty(dirty);
  });

  afterEach(() => {
    store.setAutoSave(false);
    vi.useRealTimers();
  });

  it("is off by default", async () => {
    expect(state().autoSave).toBe(false);
    edit();
    await vi.advanceTimersByTimeAsync(5000);
    expect(FS.WriteFile).not.toHaveBeenCalled();
    expect(state().files[0].dirty).toBe(true);
  });

  it("saves an edited file once the edits pause, and remembers that it is on", async () => {
    store.setAutoSave(true);
    expect(localStorage.getItem(store.AUTO_SAVE_KEY)).toBe("1");
    edit();
    await vi.advanceTimersByTimeAsync(store.AUTO_SAVE_DELAY - 100);
    edit();
    await vi.advanceTimersByTimeAsync(store.AUTO_SAVE_DELAY - 100);
    expect(FS.WriteFile).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(100);
    expect(FS.WriteFile).toHaveBeenCalledTimes(1);
    expect(FS.WriteFile).toHaveBeenCalledWith("c1", path, "text", 5);
    expect(state().files[0]).toMatchObject({ mtime: 9, dirty: false });
  });

  it("doesn't save a file whose edits were undone", async () => {
    store.setAutoSave(true);
    edit();
    edit(false);
    await vi.advanceTimersByTimeAsync(store.AUTO_SAVE_DELAY);
    expect(FS.WriteFile).not.toHaveBeenCalled();
  });

  it("saves the files already edited when it is turned on, and stops when turned off", async () => {
    edit();
    store.setAutoSave(true);
    await vi.advanceTimersByTimeAsync(store.AUTO_SAVE_DELAY);
    expect(FS.WriteFile).toHaveBeenCalledTimes(1);

    edit();
    store.setAutoSave(false);
    expect(localStorage.getItem(store.AUTO_SAVE_KEY)).toBe("0");
    await vi.advanceTimersByTimeAsync(store.AUTO_SAVE_DELAY);
    expect(FS.WriteFile).toHaveBeenCalledTimes(1);
  });

  it("waits for a reconnect without complaining", async () => {
    store.setAutoSave(true);
    useApp.setState({ conn: null });
    edit();
    await vi.advanceTimersByTimeAsync(store.AUTO_SAVE_DELAY);
    expect(FS.WriteFile).not.toHaveBeenCalled();
    expect(state().toast).toBeNull();
  });

  it("saves edits made during a save after it", async () => {
    store.setAutoSave(true);
    let finish!: (r: { mtime: number; conflict: boolean }) => void;
    vi.mocked(FS.WriteFile).mockReturnValueOnce(new Promise((r) => (finish = r)) as ReturnType<typeof FS.WriteFile>);
    edit();
    await vi.advanceTimersByTimeAsync(store.AUTO_SAVE_DELAY);
    edit();
    await vi.advanceTimersByTimeAsync(store.AUTO_SAVE_DELAY);
    expect(FS.WriteFile).toHaveBeenCalledTimes(1);

    vi.mocked(buffers.isDirty).mockReturnValueOnce(true);
    finish({ mtime: 9, conflict: false });
    await vi.advanceTimersByTimeAsync(store.AUTO_SAVE_DELAY);
    expect(FS.WriteFile).toHaveBeenCalledTimes(2);
    expect(state().files[0].dirty).toBe(false);
  });

  it("asks about a conflict once, and tries again only after the next edit", async () => {
    store.setAutoSave(true);
    vi.mocked(FS.WriteFile).mockResolvedValue({ mtime: 0, conflict: true });
    edit();
    await vi.advanceTimersByTimeAsync(store.AUTO_SAVE_DELAY);
    const dialog = state().dialog;
    expect(dialog).toMatchObject({ kind: "confirm", title: "File changed on the server" });
    dialog!.resolve("cancel");
    await vi.advanceTimersByTimeAsync(store.AUTO_SAVE_DELAY * 5);
    expect(FS.WriteFile).toHaveBeenCalledTimes(1);

    edit();
    await vi.advanceTimersByTimeAsync(store.AUTO_SAVE_DELAY);
    expect(FS.WriteFile).toHaveBeenCalledTimes(2);
    state().dialog!.resolve("cancel");
    await vi.advanceTimersByTimeAsync(0);
  });

  it("follows another window that turns it on or off", async () => {
    edit();
    window.dispatchEvent(new StorageEvent("storage", { key: store.AUTO_SAVE_KEY, newValue: "1" }));
    expect(state().autoSave).toBe(true);
    await vi.advanceTimersByTimeAsync(store.AUTO_SAVE_DELAY);
    expect(FS.WriteFile).toHaveBeenCalledTimes(1);

    window.dispatchEvent(new StorageEvent("storage", { key: "matrix.other", newValue: "0" }));
    expect(state().autoSave).toBe(true);
    window.dispatchEvent(new StorageEvent("storage", { key: store.AUTO_SAVE_KEY, newValue: "0" }));
    expect(state().autoSave).toBe(false);
  });

  it("starts with the setting remembered from before", async () => {
    localStorage.setItem(store.AUTO_SAVE_KEY, "1");
    vi.resetModules();
    const fresh = await import("./store");
    expect(fresh.useApp.getState().autoSave).toBe(true);
  });
});

describe("closing files", () => {
  beforeEach(() =>
    useApp.setState({
      files: [openFileTab("/repo/a"), openFileTab("/repo/b", { dirty: true }), openFileTab("/repo/c")],
      active: "/repo/b",
    }),
  );

  it("shows the neighbouring tab", async () => {
    const closing = store.closeFile("/repo/b");
    await answer("discard");
    await closing;
    expect(state().files.map((f) => f.name)).toEqual(["a", "c"]);
    expect(state().active).toBe("/repo/c");
  });

  it("keeps an unsaved file when cancelled or when saving fails", async () => {
    let closing = store.closeFile("/repo/b");
    await answer(null);
    await closing;
    expect(state().files).toHaveLength(3);

    vi.mocked(FS.WriteFile).mockRejectedValue(new Error("disk full"));
    closing = store.closeFile("/repo/b");
    await answer("save");
    await closing;
    expect(state().files).toHaveLength(3);
    expect(buffers.dispose).not.toHaveBeenCalled();
  });
});

describe("renaming and deleting", () => {
  beforeEach(() =>
    useApp.setState({ files: [openFileTab("/repo/src/a"), openFileTab("/repo/src2/b")], active: "/repo/src/a" }),
  );

  it("moves open files along with their folder", () => {
    store.fileRenamed("/repo/src", "/repo/lib");
    expect(state().files.map((f) => f.path)).toEqual(["/repo/lib/a", "/repo/src2/b"]);
    expect(state().active).toBe("/repo/lib/a");
    expect(buffers.rename).toHaveBeenCalledTimes(1);
  });

  it("closes open files along with their folder", () => {
    store.fileDeleted("/repo/src");
    expect(state().files.map((f) => f.path)).toEqual(["/repo/src2/b"]);
    expect(state().active).toBe("/repo/src2/b");
  });
});

describe.each([
  ["Auto-Pull", "autoPull", store.AUTO_PULL_KEY, store.setAutoPull],
  ["Auto-Fetch", "autoFetch", store.AUTO_FETCH_KEY, store.setAutoFetch],
] as const)("%s", (_name, setting, key, change) => {
  it("is off by default, and remembered when changed", async () => {
    expect(useApp.getInitialState()[setting]).toBe(false);
    change(true);
    expect(useApp.getState()[setting]).toBe(true);
    vi.resetModules();
    expect((await import("./store")).useApp.getState()[setting]).toBe(true);
    change(false);
    expect(useApp.getState()[setting]).toBe(false);
    expect(localStorage.getItem(key)).toBe("0");
  });

  it("follows another window", () => {
    window.dispatchEvent(new StorageEvent("storage", { key, newValue: "1" }));
    expect(useApp.getState()[setting]).toBe(true);
    window.dispatchEvent(new StorageEvent("storage", { key, newValue: "0" }));
    expect(useApp.getState()[setting]).toBe(false);
  });
});

describe("syncOpenFiles", () => {
  it("shows an image again when it changed", async () => {
    useApp.setState({ files: [openFileTab("/repo/a.png", { image: { size: 1 } }), openFileTab("/repo/b.png", { image: { size: 1 } })] });
    vi.mocked(FS.ReadFile).mockImplementation((async (_id: string, path: string) =>
      content("", { image: true, mtime: path === "/repo/a.png" ? 2 : 1, size: 9 })) as unknown as typeof FS.ReadFile);
    await store.syncOpenFiles("/repo");
    expect(state().files.map((f) => [f.name, f.mtime, f.image?.size])).toEqual([
      ["a.png", 2, 9],
      ["b.png", 1, 1],
    ]);
    expect(buffers.replaceContent).not.toHaveBeenCalled();
  });

  it("reloads changed files, closes deleted ones and keeps unsaved edits", async () => {
    useApp.setState({
      files: [openFileTab("/repo/changed"), openFileTab("/repo/gone"), openFileTab("/repo/edited", { dirty: true })],
    });
    vi.mocked(FS.ReadFile).mockImplementation((async (_id: string, path: string) => {
      if (path === "/repo/gone") throw new Error("file does not exist");
      return content("new", { mtime: 2 });
    }) as unknown as typeof FS.ReadFile);
    await store.syncOpenFiles("/repo");
    expect(state().files.map((f) => [f.name, f.mtime])).toEqual([
      ["changed", 2],
      ["edited", 1],
    ]);
    expect(buffers.replaceContent).toHaveBeenCalledExactlyOnceWith("/repo/changed", "new");
  });
});

describe("workspace", () => {
  it("disconnecting closes files and remote terminals but keeps local ones", async () => {
    useApp.setState({
      files: [openFileTab("/repo/a")],
      terms: [termTab("r"), termTab("l", { kind: "local" })],
      activeTerm: "r",
    });
    expect(await store.disconnect()).toBe(true);
    expect(state()).toMatchObject({ conn: null, target: null, root: null, files: [], active: null, activeTerm: "l" });
    expect(state().terms.map((t) => t.id)).toEqual(["l"]);
    expect(SSH.Disconnect).toHaveBeenCalledWith("c1");
  });

  it("stays connected if the user keeps their unsaved changes", async () => {
    useApp.setState({ files: [openFileTab("/repo/a", { dirty: true })] });
    const leaving = store.disconnect();
    await answer("cancel");
    expect(await leaving).toBe(false);
    expect(state().conn).toBe(remote);
    expect(SSH.Disconnect).not.toHaveBeenCalled();
  });

  it("a lost connection keeps the files open", () => {
    useApp.setState({ files: [openFileTab("/repo/a", { dirty: true })] });
    store.connectionLost("another");
    expect(state().conn).toBe(remote);
    store.connectionLost("c1");
    expect(state()).toMatchObject({ conn: null, root: "/repo" });
    expect(state().files).toHaveLength(1);
  });
});

describe("recent workspaces", () => {
  it("lists the latest first, without duplicates, up to 12", () => {
    for (let i = 0; i < 14; i++) store.openFolder(remote, `/r${i}`);
    store.openFolder(remote, "/r5");
    const roots = store.loadRecent().map((r) => r.root);
    expect(roots).toHaveLength(12);
    expect(roots.slice(0, 2)).toEqual(["/r5", "/r13"]);
    expect(roots.filter((r) => r === "/r5")).toHaveLength(1);
  });

  it("survives damaged storage", () => {
    localStorage.setItem("matrix.recent", "{oops");
    expect(store.loadRecent()).toEqual([]);
  });

  it("tells the menu and views whenever the list changes", async () => {
    const version = () => state().recentVersion;
    await store.openFolder(remote, "/a");
    expect(version()).toBe(1);
    store.forgetRecent({ ...target, label: "me@box", root: "/a" });
    expect(version()).toBe(2);
    store.clearRecent();
    expect(version()).toBe(3);
  });

  it("knows which one is open in this window", async () => {
    await store.openFolder(remote, "/a");
    expect(store.isOpenHere({ ...target, label: "me@box", root: "/a" })).toBe(true);
    expect(store.isOpenHere({ ...target, label: "me@box", root: "/b" })).toBe(false);
    expect(store.isOpenHere({ ...target, label: "other", root: "/a" })).toBe(false);
  });

  it("clearing empties the list but keeps this window's tabs and what reopens at launch", async () => {
    const sessions = () => JSON.parse(localStorage.getItem("matrix.sessions") ?? "{}");
    await store.openFolder(remote, "/a");
    useApp.setState({ files: [openFileTab("/a/x")] });
    await store.openFolder(remote, "/b");
    useApp.setState({ files: [openFileTab("/b/y")] });
    expect(Object.keys(sessions())).toEqual(["recent:me@box:/a", "recent:me@box:/b"]);
    store.clearRecent();
    expect(store.loadRecent()).toEqual([]);
    expect(Object.keys(sessions())).toEqual(["recent:me@box:/b"]);
    sessionStorage.clear();
    window.history.replaceState(null, "", "/");
    expect(store.workspaceToRestore()).toMatchObject({ root: "/b" });
  });

  it("clearing with no workspace open drops every session", () => {
    localStorage.setItem("matrix.sessions", JSON.stringify({ "recent:me@box:/a": {} }));
    useApp.setState({ root: null });
    store.clearRecent();
    expect(localStorage.getItem("matrix.sessions")).toBe("{}");
  });
});

describe("reopening the last workspace", () => {
  beforeEach(() => {
    sessionStorage.clear();
    window.history.replaceState(null, "", "/");
  });

  it("the window opened at launch reopens the workspace opened last, once", () => {
    store.openFolder(remote, "/a");
    store.openFolder(remote, "/b");
    expect(store.workspaceToRestore()).toEqual({ ...target, label: "me@box", root: "/b" });
    // Not again when the window reloads.
    expect(store.workspaceToRestore()).toBeNull();
  });

  it("a new window starts empty", () => {
    store.openFolder(remote, "/a");
    window.history.replaceState(null, "", "/?new");
    expect(store.workspaceToRestore()).toBeNull();
  });

  it("a window opened from the Dock's Recent Workspaces opens the one picked, once", () => {
    store.openFolder(remote, "/a");
    store.openFolder(remote, "/my app&b");
    window.history.replaceState(null, "", `/?new&open=${encodeURIComponent("recent:me@box:/a")}`);
    expect(store.workspaceToRestore()).toEqual({ ...target, label: "me@box", root: "/a" });
    expect(store.workspaceToRestore()).toBeNull();
    sessionStorage.clear();
    // Go escapes the key with url.QueryEscape, which writes spaces as "+".
    window.history.replaceState(null, "", "/?new&open=recent%3Ame%40box%3A%2Fmy+app%26b");
    expect(store.workspaceToRestore()).toMatchObject({ root: "/my app&b" });
  });

  it("a window opened from the Dock to connect to a host or pick a folder does it once", () => {
    window.history.replaceState(null, "", `/?new&host=${encodeURIComponent("my box")}`);
    expect(store.dockRequest()).toEqual({ host: "my box" });
    expect(store.dockRequest()).toBeNull();
    // It doesn't reopen the workspace open last either.
    expect(store.workspaceToRestore()).toBeNull();
    sessionStorage.clear();
    window.history.replaceState(null, "", "/?new&pick");
    expect(store.dockRequest()).toEqual({ pick: true });
    expect(store.dockRequest()).toBeNull();
  });

  it("other windows weren't opened for anything from the Dock", () => {
    for (const url of ["/", "/?new", "/?new&open=recent%3Ame%40box%3A%2Fa", "/?new&host="]) {
      sessionStorage.clear();
      window.history.replaceState(null, "", url);
      expect(store.dockRequest()).toBeNull();
    }
  });

  it("a window opened for a workspace no longer listed starts empty", () => {
    store.openFolder(remote, "/a");
    window.history.replaceState(null, "", "/?new&open=recent%3Ame%40box%3A%2Fgone");
    expect(store.workspaceToRestore()).toBeNull();
  });

  it("has nothing to reopen at first, or with damaged storage", () => {
    expect(store.workspaceToRestore()).toBeNull();
    sessionStorage.clear();
    localStorage.setItem("matrix.last", "{oops");
    expect(store.workspaceToRestore()).toBeNull();
  });

  it("forgets a remote workspace the user closes, but not one whose connection dropped", async () => {
    store.openFolder(remote, "/a");
    store.connectionLost("c1");
    expect(store.workspaceToRestore()).toMatchObject({ root: "/a" });
    sessionStorage.clear();
    expect(await store.disconnect()).toBe(true);
    expect(store.workspaceToRestore()).toBeNull();
  });

  it("forgets a local folder the user closes", async () => {
    const opening = store.openLocalFolder("/notes");
    await answer("close");
    await opening;
    expect(store.workspaceToRestore()).toMatchObject({ local: true, root: "/notes" });
    sessionStorage.clear();
    await store.disconnect();
    expect(store.workspaceToRestore()).toBeNull();
  });

  it("keeps the workspace another window opened later", async () => {
    store.openFolder(remote, "/b");
    // This window still shows /a; another one opened /b after it.
    useApp.setState({ root: "/a" });
    await store.disconnect();
    expect(store.workspaceToRestore()).toMatchObject({ root: "/b" });
  });

  it("forgets a workspace removed from the recent list", () => {
    store.openFolder(remote, "/a");
    store.openFolder(remote, "/b");
    store.forgetRecent({ ...target, label: "me@box", root: "/a" });
    expect(store.workspaceToRestore()).toMatchObject({ root: "/b" });
    sessionStorage.clear();
    store.forgetRecent({ ...target, label: "me@box", root: "/b" });
    expect(store.workspaceToRestore()).toBeNull();
  });
});

describe("workspace sessions", () => {
  const sessions = () => JSON.parse(localStorage.getItem("matrix.sessions") ?? "{}");
  const save = (key: string, session: object) =>
    localStorage.setItem("matrix.sessions", JSON.stringify({ ...sessions(), [key]: session }));
  const session = (over: object = {}) => ({ files: [], active: null, sidebarView: "files", sidebarOpen: true, terminalOpen: false, ...over });
  /** Reads every file as text, waiting for `gate` if given. */
  const readAll = (gate?: Promise<void>) =>
    vi.mocked(FS.ReadFile).mockImplementation((async (_id: string, path: string) => {
      await gate;
      if (path.includes("gone")) throw new Error("no such file");
      return content(path, { binary: path.endsWith(".png") });
    }) as unknown as typeof FS.ReadFile);

  beforeEach(() => {
    useApp.setState({ root: null });
    // The state set up for every test was saved as a session of /repo.
    localStorage.removeItem("matrix.sessions");
  });

  it("saves the tabs, the current file and the sidebar as they change", async () => {
    await store.openFolder(remote, "/repo");
    useApp.setState({ files: [openFileTab("/repo/a"), openFileTab("/repo/b")], active: "/repo/b" });
    store.selectSidebarView("git");
    expect(sessions()["recent:me@box:/repo"]).toEqual(session({ files: ["/repo/a", "/repo/b"], active: "/repo/b", sidebarView: "git" }));
    store.toggleSidebar(false);
    expect(sessions()["recent:me@box:/repo"].sidebarOpen).toBe(false);
  });

  it("saves whether the terminal panel is open", async () => {
    await store.openFolder(remote, "/repo");
    store.toggleTerminal(true);
    expect(sessions()["recent:me@box:/repo"].terminalOpen).toBe(true);
    store.toggleTerminal(false);
    expect(sessions()["recent:me@box:/repo"].terminalOpen).toBe(false);
  });

  it("opens the terminal panel with a new shell in the workspace when it was open", async () => {
    save("recent:me@box:/repo", session({ terminalOpen: true }));
    await store.openFolder(remote, "/repo");
    expect(state().terminalOpen).toBe(true);
    expect(Term.Open).toHaveBeenCalledWith(expect.objectContaining({ kind: "remote", connId: "c1", cwd: "/repo" }));
  });

  it("closes the terminal panel when it was closed, and leaves it alone in an older session", async () => {
    useApp.setState({ terms: [termTab("t1", { kind: "local" })], terminalOpen: true });
    save("recent:me@box:/a", session());
    await store.openFolder(remote, "/a");
    expect(state().terminalOpen).toBe(false);
    useApp.setState({ terminalOpen: true });
    save("recent:me@box:/b", { files: [], active: null, sidebarView: "files", sidebarOpen: true });
    await store.openFolder(remote, "/b");
    expect(state().terminalOpen).toBe(true);
    expect(Term.Open).not.toHaveBeenCalled();
  });

  it("keeps the terminal panel open in the session of a workspace closed with a remote shell", async () => {
    await store.openFolder(remote, "/repo");
    useApp.setState({ terms: [termTab("t1")], activeTerm: "t1", terminalOpen: true });
    await store.disconnect();
    expect(Term.Close).toHaveBeenCalledWith("t1");
    expect(state()).toMatchObject({ terms: [], terminalOpen: false });
    expect(sessions()["recent:me@box:/repo"].terminalOpen).toBe(true);
  });

  it("saves a diff or terminal tab in front as no current file", async () => {
    await store.openFolder(remote, "/repo");
    useApp.setState({ files: [openFileTab("/repo/a")], active: "term:t1" });
    expect(sessions()["recent:me@box:/repo"]).toMatchObject({ files: ["/repo/a"], active: null });
  });

  it("reopens them in their order when the workspace opens", async () => {
    save("recent:me@box:/repo", session({ files: ["/repo/a", "/repo/gone", "/repo/i.png", "/repo/c"], active: "/repo/c", sidebarView: "git", sidebarOpen: false }));
    readAll();
    await store.openFolder(remote, "/repo");
    expect(state().files.map((f) => f.path)).toEqual(["/repo/a", "/repo/i.png", "/repo/c"]);
    expect(state().files[1].notice).toMatch(/binary/);
    expect(buffers.create).toHaveBeenCalledTimes(2);
    expect(state()).toMatchObject({ active: "/repo/c", sidebarView: "git", sidebarOpen: false });
    // What is shown now is what is saved: the file that is gone is left out.
    expect(sessions()["recent:me@box:/repo"].files).toEqual(["/repo/a", "/repo/i.png", "/repo/c"]);
  });

  it("opens a file picked on this Mac after the tabs of its folder", async () => {
    save("recent:This Mac:/notes", session({ files: ["/notes/a", "/notes/b"], active: "/notes/a" }));
    readAll();
    const opening = store.openLocalFolder("/notes", "/notes/new");
    await answer("close");
    await opening;
    expect(state().files.map((f) => f.path)).toEqual(["/notes/a", "/notes/b", "/notes/new"]);
    expect(state().active).toBe("/notes/new");
  });

  it("makes the first tab current when no file was", async () => {
    save("recent:me@box:/repo", session({ files: ["/repo/a", "/repo/b"] }));
    readAll();
    await store.openFolder(remote, "/repo");
    expect(state().active).toBe("/repo/a");
  });

  it("leaves the sidebar alone for a workspace without a session", async () => {
    useApp.setState({ sidebarView: "git", sidebarOpen: false });
    await store.openFolder(remote, "/repo");
    expect(state()).toMatchObject({ files: [], sidebarView: "git", sidebarOpen: false });
    expect(FS.ReadFile).not.toHaveBeenCalled();
  });

  it("keeps a file the user opened meanwhile, after the restored ones and in front", async () => {
    save("recent:me@box:/repo", session({ files: ["/repo/a", "/repo/b"], active: "/repo/a" }));
    let release!: () => void;
    readAll(new Promise((r) => (release = r)));
    const opening = store.openFolder(remote, "/repo");
    useApp.setState({ files: [openFileTab("/repo/b"), openFileTab("/repo/x")], active: "/repo/x" });
    // Nothing is saved until the tabs are back.
    expect(sessions()["recent:me@box:/repo"].files).toEqual(["/repo/a", "/repo/b"]);
    release();
    await opening;
    expect(state().files.map((f) => f.path)).toEqual(["/repo/a", "/repo/b", "/repo/x"]);
    expect(state().active).toBe("/repo/x");
    expect(sessions()["recent:me@box:/repo"]).toMatchObject({ files: ["/repo/a", "/repo/b", "/repo/x"], active: "/repo/x" });
  });

  it("drops the tabs if another workspace opened meanwhile", async () => {
    save("recent:me@box:/repo", session({ files: ["/repo/a"] }));
    let release!: () => void;
    readAll(new Promise((r) => (release = r)));
    const opening = store.openFolder(remote, "/repo");
    useApp.setState({ root: "/other" });
    release();
    await opening;
    expect(state().files).toEqual([]);
  });

  it("ignores damaged storage", async () => {
    localStorage.setItem("matrix.sessions", "{oops");
    await store.openFolder(remote, "/repo");
    localStorage.setItem("matrix.sessions", "[1]");
    await store.openFolder(remote, "/repo");
    save("recent:me@box:/repo", { files: "nope", sidebarView: "odd" });
    await store.openFolder(remote, "/repo");
    expect(state()).toMatchObject({ files: [], sidebarView: "files", sidebarOpen: true });
  });

  it("reopens with the Claude view", async () => {
    save("recent:me@box:/repo", session({ sidebarView: "claude" }));
    await store.openFolder(remote, "/repo");
    expect(state().sidebarView).toBe("claude");
  });

  it("keeps the session when the workspace is closed, but not after the connection drops", async () => {
    await store.openFolder(remote, "/repo");
    useApp.setState({ files: [openFileTab("/repo/a")], active: "/repo/a" });
    store.connectionLost("c1");
    useApp.setState({ files: [] });
    expect(sessions()["recent:me@box:/repo"].files).toEqual(["/repo/a"]);
    useApp.setState({ conn: remote, files: [openFileTab("/repo/a")] });
    await store.disconnect();
    expect(sessions()["recent:me@box:/repo"].files).toEqual(["/repo/a"]);
  });

  it("forgets the session of a workspace that left the recent list", async () => {
    for (let i = 0; i < 12; i++) {
      await store.openFolder(remote, `/r${i}`);
      useApp.setState({ files: [openFileTab(`/r${i}/a`)] });
    }
    expect(Object.keys(sessions())).toHaveLength(12);
    await store.openFolder(remote, "/r12");
    expect(sessions()["recent:me@box:/r0"]).toBeUndefined();
    store.forgetRecent({ ...target, label: "me@box", root: "/r11" });
    expect(sessions()["recent:me@box:/r11"]).toBeUndefined();
    expect(sessions()["recent:me@box:/r10"]).toBeDefined();
  });
});

describe("terminals", () => {
  it("starts in the open folder on the remote host", async () => {
    await store.newTerminal("remote");
    const { id } = state().terms[0];
    expect(Term.Open).toHaveBeenCalledWith({ id, kind: "remote", connId: "c1", cwd: "/repo", cols: 80, rows: 24, command: "" });
    expect(state()).toMatchObject({ activeTerm: id, terminalOpen: true });
    expect(terminals.started).toHaveBeenCalledWith(id);
  });

  it("a local terminal doesn't start in a remote folder", async () => {
    await store.newTerminal("local");
    expect(Term.Open).toHaveBeenCalledWith(expect.objectContaining({ kind: "local", connId: "", cwd: "" }));
  });

  it("keeps the tab of a shell that failed to start", async () => {
    vi.mocked(Term.Open).mockRejectedValue(new Error("no pty"));
    await store.newTerminal("remote");
    expect(state().terms[0].exited).toBe(true);
    expect(terminals.writeln).toHaveBeenCalledWith(state().terms[0].id, expect.stringContaining("no pty"));
  });

  it("moves between the panel and the main area", () => {
    useApp.setState({ terms: [termTab("t1")], activeTerm: "t1", terminalOpen: true });
    store.moveTerminal("t1", "editor");
    // Nothing is left in the panel, so it closes.
    expect(state()).toMatchObject({ active: "term:t1", activeTerm: null, terminalOpen: false });
    store.moveTerminal("t1", "panel");
    expect(state()).toMatchObject({ active: null, activeTerm: "t1", terminalOpen: true });
    expect(Term.Close).not.toHaveBeenCalled();
  });
});

describe("Claude sessions", () => {
  const id = "0a68c73b-7b5a-4554-a5aa-f3098d635b68";

  it("resumes a session in a tab of the main area, named after it", async () => {
    await store.resumeClaude({ id, title: "Fix the build" });
    const tab = state().terms[0];
    expect(tab).toMatchObject({ kind: "remote", title: "Fix the build", session: id, place: "editor" });
    expect(Term.Open).toHaveBeenCalledWith(expect.objectContaining({ kind: "remote", connId: "c1", cwd: "/repo", command: `claude --resume ${id}` }));
    expect(state().active).toBe(store.termKey(tab.id));
    expect(store.isClaudeTab(tab)).toBe(true);
  });

  it("runs on this Mac in a local folder", async () => {
    useApp.setState({ conn: { ...remote, id: "local" }, target: null });
    await store.resumeClaude({ id, title: "t" });
    expect(Term.Open).toHaveBeenCalledWith(expect.objectContaining({ kind: "local", connId: "", cwd: "/repo" }));
  });

  it("shows the tab already running the session instead of starting another", async () => {
    useApp.setState({ terms: [termTab("t1", { session: id, place: "panel" })], terminalOpen: false });
    await store.resumeClaude({ id, title: "t" });
    expect(Term.Open).not.toHaveBeenCalled();
    expect(state()).toMatchObject({ activeTerm: "t1", terminalOpen: true });
    expect(terminals.focus).toHaveBeenCalledWith("t1");
  });

  it("starts it again when its tab has ended", async () => {
    useApp.setState({ terms: [termTab("t1", { session: id, exited: true })] });
    await store.resumeClaude({ id, title: "t" });
    expect(Term.Open).toHaveBeenCalledTimes(1);
    expect(state().terms).toHaveLength(2);
  });

  it("removes a session once the user agrees, closing its tab first", async () => {
    useApp.setState({ terms: [termTab("t1", { session: id }), termTab("t2")] });
    let removing = store.removeClaudeSession({ id, title: "Fix the build" });
    await answer("cancel");
    expect(await removing).toBe(false);
    expect(FS.DeleteClaudeSession).not.toHaveBeenCalled();

    removing = store.removeClaudeSession({ id, title: "Fix the build" });
    const dialog = await vi.waitUntil(() => state().dialog);
    expect(dialog).toMatchObject({ title: "Remove Claude session?", message: expect.stringContaining("Its tab is closed.") });
    await answer("remove");
    expect(await removing).toBe(true);
    expect(FS.DeleteClaudeSession).toHaveBeenCalledWith("c1", "/repo", id);
    expect(Term.Close).toHaveBeenCalledWith("t1");
    expect(state().terms.map((t) => t.id)).toEqual(["t2"]);
  });

  it("says so when a session can't be removed", async () => {
    vi.mocked(FS.DeleteClaudeSession).mockRejectedValue(new Error("read-only"));
    const removing = store.removeClaudeSession({ id, title: "t" });
    expect(state().dialog).toMatchObject({ message: expect.not.stringContaining("tab") });
    await answer("remove");
    expect(await removing).toBe(false);
    expect(state().toast).toMatchObject({ text: expect.stringContaining("read-only"), error: true });
  });

  it("removes all sessions, closing the Claude tabs of the workspace", async () => {
    vi.mocked(FS.DeleteClaudeSessions).mockResolvedValue(3);
    useApp.setState({
      terms: [termTab("t1", { session: id }), termTab("t2", { title: "claude" }), termTab("t3"), termTab("t4", { title: "claude", kind: "local" })],
    });
    let removing = store.removeAllClaudeSessions();
    expect(state().dialog).toMatchObject({ message: expect.stringContaining("Every Claude session of repo") });
    expect(state().dialog).toMatchObject({ message: expect.stringContaining("The 2 open Claude tabs are closed.") });
    await answer(null);
    expect(await removing).toBe(false);

    removing = store.removeAllClaudeSessions();
    await answer("remove");
    expect(await removing).toBe(true);
    expect(FS.DeleteClaudeSessions).toHaveBeenCalledWith("c1", "/repo");
    expect(state().terms.map((t) => t.id)).toEqual(["t3", "t4"]);
    expect(state().toast).toMatchObject({ text: "Removed 3 Claude sessions.", error: false });

    vi.mocked(FS.DeleteClaudeSessions).mockResolvedValue(1);
    useApp.setState({ terms: [termTab("t5", { title: "claude" })] });
    removing = store.removeAllClaudeSessions();
    expect(state().dialog).toMatchObject({ message: expect.stringContaining("The open Claude tab is closed.") });
    await answer("remove");
    await removing;
    expect(state().toast?.text).toBe("Removed 1 Claude session.");
  });

  it("says so when not all sessions could be removed", async () => {
    vi.mocked(FS.DeleteClaudeSessions).mockRejectedValue(new Error("read-only"));
    const removing = store.removeAllClaudeSessions();
    expect(state().dialog).toMatchObject({ message: expect.not.stringContaining("tab") });
    await answer("remove");
    expect(await removing).toBe(true);
    expect(state().toast).toMatchObject({ text: expect.stringContaining("read-only"), error: true });
  });

  it("removes nothing without an open folder", async () => {
    useApp.setState({ root: null });
    expect(await store.removeClaudeSession({ id, title: "t" })).toBe(false);
    expect(await store.removeAllClaudeSessions()).toBe(false);
    expect(state().dialog).toBeNull();
  });

  it("tells Claude tabs from shells", () => {
    expect(store.isClaudeTab(termTab("t1", { title: "claude (2)" }))).toBe(true);
    expect(store.isClaudeTab(termTab("t1", { title: "me@box" }))).toBe(false);
  });
});

it("selecting the current sidebar view again hides the sidebar", () => {
  store.selectSidebarView("git");
  expect(state()).toMatchObject({ sidebarView: "git", sidebarOpen: true });
  store.selectSidebarView("git");
  expect(state().sidebarOpen).toBe(false);
  store.selectSidebarView("git");
  expect(state().sidebarOpen).toBe(true);
});

describe("diffs", () => {
  const diff = (path: string, hash = "a".repeat(40)) => ({
    root: "/repo",
    file: { path, origPath: "", status: "M" },
    commit: { hash, shortHash: hash.slice(0, 7), subject: "Change things" },
    staged: false,
  });
  const keyA = store.diffKey("a".repeat(40), "a.ts");
  const keyB = store.diffKey("a".repeat(40), "b.ts");

  it("opens a tab once, after the files, and makes it current", () => {
    useApp.setState({ files: [openFileTab("/repo/x")], active: "/repo/x" });
    store.openDiff(diff("a.ts"));
    store.openDiff(diff("b.ts"));
    store.openDiff(diff("a.ts"));
    expect(state().diffs.map((d) => d.key)).toEqual([keyA, keyB]);
    expect(state().active).toBe(keyA);
    // The same file in another commit is another tab, and so are its changes not committed yet.
    store.openDiff(diff("a.ts", "b".repeat(40)));
    store.openDiff({ ...diff("a.ts"), commit: null, staged: true });
    store.openDiff({ ...diff("a.ts"), commit: null, staged: false });
    expect(state().diffs.map((d) => d.key)).toEqual([keyA, keyB, `diff:${"b".repeat(40)}:a.ts`, "diff:staged:a.ts", "diff:changes:a.ts"]);
  });

  it("closes, forgetting the diff and showing the next tab", () => {
    store.openDiff(diff("a.ts"));
    store.openDiff(diff("b.ts"));
    useApp.setState({ active: keyA });
    store.closeActiveTab();
    expect(diffs.dispose).toHaveBeenCalledWith(keyA);
    expect(state()).toMatchObject({ active: keyB, diffs: [{ key: keyB }] });
    store.closeDiff(keyB);
    expect(state()).toMatchObject({ active: null, diffs: [] });
  });

  it("closes them all when the workspace closes", async () => {
    store.openDiff(diff("a.ts"));
    store.openDiff(diff("b.ts"));
    expect(await store.disconnect()).toBe(true);
    expect(state()).toMatchObject({ diffs: [], active: null });
    expect(vi.mocked(diffs.dispose).mock.calls).toEqual([[keyA], [keyB]]);
  });
});

describe("About Matrix", () => {
  it("opens one tab, after the others, and makes it current", () => {
    useApp.setState({ files: [openFileTab("/repo/x")], terms: [termTab("t1", { place: "editor" })], active: "/repo/x" });
    store.openPage(store.ABOUT_KEY);
    expect(state()).toMatchObject({ pages: ["about"], active: store.ABOUT_KEY });
    useApp.setState({ active: "/repo/x" });
    store.openPage(store.ABOUT_KEY);
    expect(state()).toMatchObject({ pages: ["about"], active: store.ABOUT_KEY });
  });

  it("closes with ⌘W, showing the tab before it", () => {
    useApp.setState({ terms: [termTab("t1", { place: "editor" })] });
    store.openPage(store.ABOUT_KEY);
    store.closeActiveTab();
    expect(state()).toMatchObject({ pages: [], active: "term:t1" });
  });

  it("stays open when the workspace closes", async () => {
    useApp.setState({ files: [openFileTab("/repo/x")], active: "/repo/x" });
    store.openPage(store.ABOUT_KEY);
    expect(await store.disconnect()).toBe(true);
    expect(state()).toMatchObject({ pages: ["about"], active: store.ABOUT_KEY, files: [] });
    store.closePage(store.ABOUT_KEY);
    expect(state()).toMatchObject({ pages: [], active: null });
  });
});

describe("blank tabs", () => {
  it("open after the other tabs, each a new one, only while a folder is open", () => {
    useApp.setState({ files: [openFileTab("/repo/x")], active: "/repo/x" });
    store.openPage(store.ABOUT_KEY);
    store.openBlank();
    store.openBlank();
    const [first, second] = state().blanks;
    expect(first).not.toBe(second);
    expect(store.isBlank(first)).toBe(true);
    expect(state().active).toBe(second);
    expect(store.isBlank("/repo/x")).toBe(false);
    expect(store.isBlank(null)).toBe(false);

    for (const over of [{ root: null }, { conn: null }]) {
      useApp.setState({ ...over, blanks: [], active: null });
      store.openBlank();
      expect(state()).toMatchObject({ blanks: [], active: null });
    }
  });

  it("close with ⌘W, showing the tab before", () => {
    useApp.setState({ files: [openFileTab("/repo/x")], active: "/repo/x" });
    store.openBlank();
    store.openBlank();
    const [first] = state().blanks;
    store.closeActiveTab();
    expect(state()).toMatchObject({ blanks: [first], active: first });
    store.closeBlank(first);
    expect(state()).toMatchObject({ blanks: [], active: "/repo/x" });
  });

  it("close when the workspace closes", async () => {
    store.openBlank();
    expect(await store.disconnect()).toBe(true);
    expect(state()).toMatchObject({ blanks: [], active: null });
  });

  it.each([
    ["shell", ""],
    ["claude", "claude"],
  ] as const)("become a %s in the main area, where the workspace is", async (what, command) => {
    store.openBlank();
    store.openBlank();
    const [first, second] = state().blanks;
    await store.openFromBlank(first, what);
    expect(Term.Open).toHaveBeenCalledWith(expect.objectContaining({ kind: "remote", connId: "c1", cwd: "/repo", command }));
    const [term] = state().terms;
    expect(term).toMatchObject({ place: "editor", title: what === "claude" ? "claude" : "me@box" });
    expect(state()).toMatchObject({ blanks: [second], active: store.termKey(term.id) });
  });
});

describe("markdown preview", () => {
  afterEach(() => localStorage.removeItem(store.MARKDOWN_PREVIEW_KEY));

  it("is for the markdown file in front", () => {
    useApp.setState({ files: [openFileTab("/repo/a.md"), openFileTab("/repo/b.txt"), openFileTab("/repo/c.md", { notice: "binary" })] });
    for (const [active, want] of [
      ["/repo/a.md", true],
      ["/repo/b.txt", false],
      ["/repo/c.md", false],
      [null, false],
    ] as const) {
      useApp.setState({ active });
      expect([active, store.canPreview()]).toEqual([active, want]);
    }
  });

  it("is remembered for every window, and followed when another window changes it", () => {
    useApp.setState({ files: [openFileTab("/repo/a.md")], active: "/repo/a.md" });
    store.toggleMarkdownPreview();
    expect(state().markdownPreview).toBe(true);
    expect(localStorage.getItem(store.MARKDOWN_PREVIEW_KEY)).toBe("1");
    window.dispatchEvent(new StorageEvent("storage", { key: store.MARKDOWN_PREVIEW_KEY, newValue: "0" }));
    expect(state().markdownPreview).toBe(false);
    // Only from a markdown file.
    useApp.setState({ active: null });
    store.toggleMarkdownPreview();
    expect(state().markdownPreview).toBe(false);
  });
});
