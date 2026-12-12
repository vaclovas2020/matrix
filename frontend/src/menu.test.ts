import { beforeEach, expect, it, vi } from "vitest";
import { FS, Menu, SSH } from "./api";
import { menuLabel, reportRecent } from "./menu";
import { loadRecent, openFolder, useApp } from "./store";
import { remote, target } from "./test/fixtures";
import { emit } from "./test/wails-runtime";

vi.mock("./buffers");
vi.mock("./terminals");

const box = { ...target, label: "me@box", root: "/srv/app" };
const notes = { host: "", user: "", port: 0, label: "This Mac", root: "/Users/me/notes", local: true };

beforeEach(() => {
  useApp.setState(useApp.getInitialState(), true);
  localStorage.setItem("matrix.recent", JSON.stringify([box, notes]));
});

it("labels a workspace with its folder, then its machine", () => {
  expect(menuLabel(box)).toBe("/srv/app — me@box");
  expect(menuLabel(notes)).toBe("/Users/me/notes — This Mac");
});

it("sends the recent workspaces to the menu, and does without a backend", async () => {
  await reportRecent();
  expect(Menu.SetRecent).toHaveBeenCalledWith([
    { key: "recent:me@box:/srv/app", label: "/srv/app — me@box" },
    { key: "recent:This Mac:/Users/me/notes", label: "/Users/me/notes — This Mac" },
  ]);
  vi.mocked(Menu.SetRecent).mockRejectedValueOnce(new Error("no backend"));
  await expect(reportRecent()).resolves.toBeUndefined();
});

it("sends the list again when it changes here or in another window", async () => {
  useApp.setState({ conn: remote, target });
  await openFolder(remote, "/srv/new");
  await vi.waitFor(() => expect(Menu.SetRecent).toHaveBeenCalledTimes(1));
  expect(vi.mocked(Menu.SetRecent).mock.calls[0][0]![0]).toEqual({ key: "recent:me@box:/srv/new", label: "/srv/new — me@box" });

  window.dispatchEvent(new StorageEvent("storage", { key: "matrix.sessions" }));
  window.dispatchEvent(new StorageEvent("storage", { key: "matrix.recent" }));
  await vi.waitFor(() => expect(Menu.SetRecent).toHaveBeenCalledTimes(2));
});

it("clears the list when asked from the menu", async () => {
  await emit("menu:clear-recent");
  expect(loadRecent()).toEqual([]);
  await vi.waitFor(() => expect(Menu.SetRecent).toHaveBeenCalledWith([]));
});

it("closes this window's workspace", async () => {
  useApp.setState({ conn: remote, target, root: "/srv/app" });
  await emit("menu:close-workspace");
  expect(useApp.getState()).toMatchObject({ conn: null, target: null, root: null });
});

it("opens the workspace picked in the menu", async () => {
  vi.mocked(FS.ResolveDir).mockImplementation((async (_id: string, dir: string) => dir) as unknown as typeof FS.ResolveDir);
  await emit("menu:open-recent", "recent:This Mac:/Users/me/notes");
  expect(useApp.getState()).toMatchObject({ conn: { id: "local" }, root: "/Users/me/notes" });
});

it("asks for a local file or folder, but not while a dialog is open", async () => {
  vi.mocked(FS.PickLocal).mockResolvedValue({ root: "", file: "" });
  useApp.setState({ dialog: { title: "t", message: "", buttons: [], resolve: () => {} } as never });
  await emit("menu:open-local");
  expect(FS.PickLocal).not.toHaveBeenCalled();
  useApp.setState({ dialog: null });
  await emit("menu:open-local");
  expect(FS.PickLocal).toHaveBeenCalledOnce();
});

it("connects to the host picked in the menu", async () => {
  vi.mocked(SSH.Connect).mockResolvedValue({ connection: remote, needPassword: false, needPassphrase: "", error: "" });
  await emit("menu:connect-host", "box");
  expect(SSH.Connect).toHaveBeenCalledWith(expect.objectContaining({ host: "box", user: "", port: 0 }));
  expect(useApp.getState()).toMatchObject({ conn: remote, target: { host: "box" } });
});
