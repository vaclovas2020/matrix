import { beforeEach, describe, expect, it, vi } from "vitest";
import { FS, SSH, type ConnectResult } from "./api";
import { connect, connectHostFromMenu, openRecentFromMenu, restoreWorkspace } from "./connect";
import { useApp, type Dialog } from "./store";
import { content, openFileTab, remote, target } from "./test/fixtures";
import { emit } from "./test/wails-runtime";

vi.mock("./buffers");
vi.mock("./terminals");

const result = (over: Partial<ConnectResult>): ConnectResult => ({
  connection: null,
  needPassword: false,
  needPassphrase: "",
  error: "",
  ...over,
});
const connected = result({ connection: remote });

/** Requests sent to Go so far. The same object is reused, so copy it at the time of the call. */
type Sent = { password: string; passphrase: string; rememberPassphrase: boolean };
let sent: Sent[];
function replies(...results: ConnectResult[]) {
  vi.mocked(SSH.Connect).mockImplementation((async (req: Sent) => {
    sent.push({ password: req.password, passphrase: req.passphrase, rememberPassphrase: req.rememberPassphrase });
    return results.shift();
  }) as unknown as typeof SSH.Connect);
}

/** Answers the open prompt, with its checkbox ticked or not if it has one. */
async function answer(value: string | null, checked?: boolean): Promise<Dialog> {
  const dialog = await vi.waitUntil(() => useApp.getState().dialog);
  dialog.resolve(value, checked);
  return dialog;
}

beforeEach(() => {
  sent = [];
  useApp.setState(useApp.getInitialState(), true);
});

describe("connect", () => {
  it("connects without asking when a key works", async () => {
    replies(connected);
    expect(await connect(target)).toBe(remote);
    expect(useApp.getState()).toMatchObject({ conn: remote, target, dialog: null });
  });

  it("asks for a key passphrase, then a password", async () => {
    replies(result({ needPassphrase: "/home/me/.ssh/id_ed25519" }), result({ needPassword: true }), connected);
    const connecting = connect(target);
    expect(await answer("phrase", true)).toMatchObject({
      title: "Passphrase for id_ed25519",
      secret: true,
      option: { label: "Remember passphrase with ssh-agent", checked: true },
    });
    const password = await answer("secret");
    expect(password).toMatchObject({ title: "Password for me@box", secret: true });
    expect(password).not.toHaveProperty("option");
    expect(await connecting).toBe(remote);
    expect(sent).toEqual([
      { password: "", passphrase: "", rememberPassphrase: false },
      { password: "", passphrase: "phrase", rememberPassphrase: true },
      { password: "secret", passphrase: "phrase", rememberPassphrase: true },
    ]);
  });

  it("leaves the passphrase out of ssh-agent when the box is unticked", async () => {
    replies(result({ needPassphrase: "/home/me/.ssh/id_ed25519" }), connected);
    const connecting = connect(target);
    await answer("phrase", false);
    expect(await connecting).toBe(remote);
    expect(sent[1]).toEqual({ password: "", passphrase: "phrase", rememberPassphrase: false });
  });

  it("gives up quietly when the passphrase prompt is cancelled", async () => {
    replies(result({ needPassphrase: "/home/me/.ssh/id_ed25519" }));
    const connecting = connect(target);
    await answer(null);
    expect(await connecting).toBeNull();
    expect(sent).toHaveLength(1);
  });

  it("gives up quietly when the prompt is cancelled", async () => {
    replies(result({ needPassword: true }));
    const connecting = connect(target);
    await answer(null);
    expect(await connecting).toBeNull();
    expect(useApp.getState()).toMatchObject({ conn: null, toast: null });
  });

  it("stops after five wrong passwords", async () => {
    replies(...Array.from({ length: 6 }, () => result({ needPassword: true, error: "wrong password" })));
    const connecting = connect(target);
    for (let i = 0; i < 5; i++) await answer("guess");
    expect(await connecting).toBeNull();
    expect(sent).toHaveLength(5);
    expect(useApp.getState().toast?.text).toBe("Cannot connect to me@box: too many authentication attempts");
  });
});

describe("unknown host keys", () => {
  const prompt = { requestId: "r1", host: "box", keyType: "ssh-ed25519", fingerprint: "SHA256:abc" };

  it.each([
    ["trust", true],
    ["cancel", false],
    [null, false],
  ])("answer %s is sent as %s", async (choice, trusted) => {
    const handled = emit("ssh:hostkey", prompt);
    expect(await answer(choice)).toMatchObject({ detail: "ssh-ed25519 key fingerprint:\nSHA256:abc" });
    await handled;
    expect(SSH.ConfirmHostKey).toHaveBeenCalledWith("r1", trusted);
  });
});

it("notices a dropped connection", async () => {
  useApp.setState({ conn: remote, root: "/repo" });
  await emit("ssh:disconnected", "c1");
  expect(useApp.getState()).toMatchObject({ conn: null, root: "/repo" });
});

describe("reopening the last workspace at launch", () => {
  const remember = (r: object) => localStorage.setItem("matrix.last", JSON.stringify(r));

  beforeEach(() => {
    sessionStorage.clear();
    window.history.replaceState(null, "", "/");
    vi.mocked(FS.ResolveDir).mockImplementation((async (_id: string, dir: string) => dir) as unknown as typeof FS.ResolveDir);
  });

  it("connects to the host and opens the folder, showing which one meanwhile", async () => {
    remember({ ...target, label: "me@box", root: "/srv/app" });
    replies(connected);
    const restoring = restoreWorkspace();
    expect(useApp.getState().restoring).toBe("recent:me@box:/srv/app");
    await restoring;
    expect(SSH.Connect).toHaveBeenCalledWith(expect.objectContaining({ host: "box", user: "me", port: 22 }));
    expect(FS.ResolveDir).toHaveBeenCalledWith("c1", "/srv/app");
    expect(useApp.getState()).toMatchObject({ conn: remote, root: "/srv/app", restoring: null });
  });

  it("opens a folder on this Mac", async () => {
    remember({ host: "", user: "", port: 0, label: "This Mac", root: "/Users/me/notes", local: true });
    await restoreWorkspace();
    expect(SSH.Connect).not.toHaveBeenCalled();
    expect(useApp.getState()).toMatchObject({ conn: { id: "local" }, root: "/Users/me/notes", restoring: null });
  });

  it("brings back the tabs and sidebar it had, before it stops showing that it is connecting", async () => {
    remember({ ...target, label: "me@box", root: "/srv/app" });
    localStorage.setItem(
      "matrix.sessions",
      JSON.stringify({ "recent:me@box:/srv/app": { files: ["/srv/app/a.go"], active: "/srv/app/a.go", sidebarView: "git", sidebarOpen: false } }),
    );
    replies(connected);
    vi.mocked(FS.ReadFile).mockResolvedValue(content("package a"));
    await restoreWorkspace();
    expect(FS.ReadFile).toHaveBeenCalledWith("c1", "/srv/app/a.go");
    expect(useApp.getState()).toMatchObject({ active: "/srv/app/a.go", sidebarView: "git", sidebarOpen: false, restoring: null });
    expect(useApp.getState().files.map((f) => f.path)).toEqual(["/srv/app/a.go"]);
  });

  it("reports a folder that is gone and stays on the start screen", async () => {
    remember({ host: "", user: "", port: 0, label: "This Mac", root: "/gone", local: true });
    vi.mocked(FS.ResolveDir).mockRejectedValue(new Error("no such file or directory"));
    await restoreWorkspace();
    expect(useApp.getState()).toMatchObject({ root: null, restoring: null, toast: { text: "/gone: no such file or directory", error: true } });
  });

  it("connects to the host a window was opened for from the Dock, instead of the last workspace", async () => {
    remember({ ...target, label: "me@box", root: "/srv/app" });
    window.history.replaceState(null, "", "/?new&host=box");
    replies(connected);
    await restoreWorkspace();
    expect(SSH.Connect).toHaveBeenCalledOnce();
    expect(SSH.Connect).toHaveBeenCalledWith(expect.objectContaining({ host: "box", user: "", port: 0 }));
    expect(FS.ResolveDir).not.toHaveBeenCalledWith("c1", "/srv/app");
    expect(useApp.getState()).toMatchObject({ conn: remote, restoring: null });
  });

  it("asks for a file or folder in a window opened from the Dock to pick one", async () => {
    window.history.replaceState(null, "", "/?new&pick");
    vi.mocked(FS.PickLocal).mockResolvedValue({ root: "/Users/me/notes", file: "" });
    await restoreWorkspace();
    expect(FS.PickLocal).toHaveBeenCalledOnce();
    expect(useApp.getState()).toMatchObject({ conn: { id: "local" }, root: "/Users/me/notes" });
    // Not again when the window reloads.
    await restoreWorkspace();
    expect(FS.PickLocal).toHaveBeenCalledOnce();
  });

  it("does nothing in a new window", async () => {
    remember({ ...target, label: "me@box", root: "/srv/app" });
    window.history.replaceState(null, "", "/?new");
    await restoreWorkspace();
    expect(SSH.Connect).not.toHaveBeenCalled();
    expect(useApp.getState().restoring).toBeNull();
  });
});

describe("opening from File › Recent Workspaces", () => {
  const box = { ...target, label: "me@box", root: "/srv/app" };
  const notes = { host: "", user: "", port: 0, label: "This Mac", root: "/Users/me/notes", local: true };
  const other = { ...target, label: "me@box", root: "/srv/other" };
  const local = { id: "local", label: "This Mac", host: "", user: "", port: 0, home: "" };

  beforeEach(() => {
    localStorage.setItem("matrix.recent", JSON.stringify([box, notes, other]));
    vi.mocked(FS.ResolveDir).mockImplementation((async (_id: string, dir: string) => dir) as unknown as typeof FS.ResolveDir);
  });

  it("closes a local folder and connects to the host, showing which one meanwhile", async () => {
    useApp.setState({ conn: local, root: "/Users/me/notes", files: [openFileTab("/Users/me/notes/a.md")] });
    replies(connected);
    const opening = openRecentFromMenu("recent:me@box:/srv/app");
    expect(useApp.getState().restoring).toBe("recent:me@box:/srv/app");
    await opening;
    expect(useApp.getState()).toMatchObject({ conn: remote, target, root: "/srv/app", files: [], restoring: null, dialog: null });
  });

  it("asks before leaving a remote workspace, and disconnects from it", async () => {
    useApp.setState({ conn: remote, target, root: "/srv/app" });
    replies(connected);
    const opening = openRecentFromMenu("recent:me@box:/srv/other");
    expect(await answer("close")).toMatchObject({
      title: "Close remote workspace?",
      message: "Opening /srv/other on me@box disconnects from me@box and closes its terminals.",
    });
    await opening;
    expect(SSH.Disconnect).toHaveBeenCalledWith("c1");
    expect(useApp.getState()).toMatchObject({ conn: remote, root: "/srv/other", restoring: null });
  });

  it("keeps the remote workspace if the user cancels", async () => {
    useApp.setState({ conn: remote, target, root: "/srv/app" });
    const opening = openRecentFromMenu("recent:me@box:/srv/other");
    await answer("cancel");
    await opening;
    expect(SSH.Disconnect).not.toHaveBeenCalled();
    expect(SSH.Connect).not.toHaveBeenCalled();
    expect(useApp.getState()).toMatchObject({ conn: remote, root: "/srv/app", restoring: null });
  });

  it("opens a local folder in place of a remote workspace once the user agrees", async () => {
    useApp.setState({ conn: remote, target, root: "/srv/app" });
    const opening = openRecentFromMenu("recent:This Mac:/Users/me/notes");
    expect(await answer("close")).toMatchObject({ message: "Opening local files disconnects from me@box and closes its terminals." });
    await opening;
    expect(useApp.getState()).toMatchObject({ conn: { id: "local" }, target: null, root: "/Users/me/notes", restoring: null });
  });

  it("does nothing for the workspace already open, one no longer listed, or while another opens", async () => {
    useApp.setState({ conn: remote, target, root: "/srv/app" });
    await openRecentFromMenu("recent:me@box:/srv/app");
    await openRecentFromMenu("recent:me@box:/gone");
    useApp.setState({ conn: null, target: null, root: null, restoring: "recent:me@box:/srv/app" });
    await openRecentFromMenu("recent:me@box:/srv/other");
    expect(useApp.getState().dialog).toBeNull();
    expect(SSH.Connect).not.toHaveBeenCalled();
    expect(SSH.Disconnect).not.toHaveBeenCalled();
    expect(useApp.getState().restoring).toBe("recent:me@box:/srv/app");
  });
});

describe("connectHostFromMenu", () => {
  const local = { id: "local", label: "This Mac", host: "", user: "", port: 0, home: "" };

  it("closes a local folder and connects to the host, showing which one meanwhile", async () => {
    useApp.setState({ conn: local, root: "/Users/me/notes", files: [openFileTab("/Users/me/notes/a.md")] });
    replies(connected);
    const opening = connectHostFromMenu("box");
    expect(useApp.getState().restoring).toBe("host:box");
    await opening;
    expect(SSH.Connect).toHaveBeenCalledWith(expect.objectContaining({ host: "box", user: "", port: 0 }));
    expect(useApp.getState()).toMatchObject({ conn: remote, target: { host: "box" }, root: null, files: [], restoring: null });
  });

  it("asks before leaving a remote workspace, and keeps it if the user cancels", async () => {
    useApp.setState({ conn: remote, target, root: "/srv/app" });
    const opening = connectHostFromMenu("prod");
    expect(await answer("cancel")).toMatchObject({ message: "Opening prod disconnects from me@box and closes its terminals." });
    await opening;
    expect(SSH.Connect).not.toHaveBeenCalled();
    expect(useApp.getState()).toMatchObject({ conn: remote, root: "/srv/app", restoring: null });

    replies(connected);
    const again = connectHostFromMenu("prod");
    await answer("close");
    await again;
    expect(SSH.Disconnect).toHaveBeenCalledWith("c1");
    expect(useApp.getState()).toMatchObject({ conn: remote, target: { host: "prod" }, restoring: null });
  });

  it("does nothing for the host already connected, while a dialog is open or another workspace opens", async () => {
    useApp.setState({ conn: remote, target, root: "/srv/app" });
    await connectHostFromMenu("box");
    useApp.setState({ conn: null, target: null, root: null, dialog: { title: "t" } as never });
    await connectHostFromMenu("prod");
    useApp.setState({ dialog: null, restoring: "recent:me@box:/srv/app" });
    await connectHostFromMenu("prod");
    expect(SSH.Connect).not.toHaveBeenCalled();
    expect(useApp.getState().restoring).toBe("recent:me@box:/srv/app");
  });
});
