import { beforeEach, describe, expect, it, vi } from "vitest";
import { Updates, Windows } from "./api";
import { useApp } from "./store";
import { openFileTab, termTab } from "./test/fixtures";
import { emit } from "./test/wails-runtime";
import { checkForUpdates, loadUpdateStatus, restartToUpdate } from "./updates";

vi.mock("./buffers");
vi.mock("./terminals");

const state = useApp.getState;
const dialog = () => vi.waitUntil(() => state().dialog);
const update = (over = {}) => useApp.setState({ update: { version: "1.0.0", enabled: true, ready: "", busy: false, ...over } });

beforeEach(() => useApp.setState(useApp.getInitialState(), true));

it("loads the version, and does without it if the backend isn't there", async () => {
  vi.mocked(Updates.Status).mockRejectedValueOnce(new Error("no backend"));
  await loadUpdateStatus();
  expect(state()).toMatchObject({ toast: null, update: { version: "" } });
  vi.mocked(Updates.Status).mockResolvedValueOnce({ version: "1.0.0", enabled: true, readyVersion: "1.1.0" });
  await loadUpdateStatus();
  expect(state().update).toEqual({ version: "1.0.0", enabled: true, ready: "1.1.0", busy: false });
});

it("notices an update that was downloaded in the background", async () => {
  update();
  await emit("wails:updater:update-ready", null);
  expect(state().update.ready).toBe("");
  await emit("wails:updater:update-ready", { version: "1.1.0" });
  expect(state().update.ready).toBe("1.1.0");
});

describe("checking by hand", () => {
  it.each([
    ["1.1.0", "Matrix 1.1.0 is ready. Restart to finish updating."],
    ["", "You're up to date (Matrix 1.0.0)."],
  ])("with %j ready says %s", async (readyVersion, text) => {
    update();
    vi.mocked(Updates.CheckNow).mockResolvedValue({ version: "1.0.0", enabled: true, readyVersion });
    await checkForUpdates();
    expect(state()).toMatchObject({ toast: { text }, update: { ready: readyVersion, busy: false } });
  });

  it("can be tried again after it failed", async () => {
    update();
    vi.mocked(Updates.CheckNow).mockRejectedValue(new Error("offline"));
    await checkForUpdates();
    expect(state()).toMatchObject({ toast: { text: "Update check failed: offline", error: true }, update: { busy: false } });
  });

  it.each([
    ["in development builds", { enabled: false }],
    ["while a check is running", { busy: true }],
  ])("doesn't check %s", async (_name, over) => {
    update(over);
    await checkForUpdates();
    expect(Updates.CheckNow).not.toHaveBeenCalled();
    expect(state().toast).not.toBeNull();
  });

  it.each([
    ["", {}],
    [", whatever the build says about updates", { enabled: false }],
  ])("offers the restart if an update is already waiting%s", async (_name, over) => {
    update({ ready: "1.1.0", ...over });
    await emit("menu:check-updates");
    expect(await dialog()).toMatchObject({ title: "Restart to update to Matrix 1.1.0?" });
    expect(Updates.CheckNow).not.toHaveBeenCalled();
  });
});

describe("restarting", () => {
  beforeEach(() => update({ ready: "1.1.0" }));

  it("warns about running terminals and can be put off", async () => {
    useApp.setState({ terms: [termTab("a"), termTab("b"), termTab("c", { exited: true })] });
    const restarting = restartToUpdate();
    const d = await dialog();
    expect(d).toMatchObject({ message: expect.stringContaining("2 open terminal session(s)") });
    d.resolve("later");
    await restarting;
    expect(Updates.Restart).not.toHaveBeenCalled();
  });

  it("doesn't lose unsaved changes", async () => {
    useApp.setState({ files: [openFileTab("/repo/a", { dirty: true })] });
    const restarting = restartToUpdate();
    (await dialog()).resolve("restart");
    const second = await vi.waitUntil(() => (state().dialog?.title === "Unsaved changes" ? state().dialog : null));
    second.resolve("cancel");
    await restarting;
    expect(Updates.Restart).not.toHaveBeenCalled();
  });

  it("waits until no other window has unsaved changes", async () => {
    vi.mocked(Windows.UnsavedElsewhere).mockResolvedValue(true);
    await restartToUpdate();
    expect(state().dialog).toBeNull();
    expect(state().toast).toMatchObject({ text: expect.stringContaining("Another Matrix window has unsaved changes"), error: true });
    expect(Updates.Restart).not.toHaveBeenCalled();
  });

  it("doesn't ask about discarded changes again while quitting, unless the restart fails", async () => {
    vi.mocked(Updates.Restart).mockRejectedValue(new Error("read-only"));
    useApp.setState({ files: [openFileTab("/repo/a", { dirty: true })] });
    vi.mocked(Windows.SetUnsaved).mockClear();
    const restarting = restartToUpdate();
    (await dialog()).resolve("restart");
    (await vi.waitUntil(() => (state().dialog?.title === "Unsaved changes" ? state().dialog : null))).resolve("discard");
    await restarting;
    expect(vi.mocked(Windows.SetUnsaved).mock.calls).toEqual([[false], [true]]);
  });

  it("restarts, and says so if that fails", async () => {
    vi.mocked(Updates.Restart).mockRejectedValue(new Error("read-only"));
    const restarting = restartToUpdate();
    (await dialog()).resolve("restart");
    await restarting;
    expect(Updates.Restart).toHaveBeenCalledOnce();
    expect(state().toast?.text).toBe("Could not restart: read-only");
  });
});
