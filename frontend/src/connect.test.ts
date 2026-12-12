import { beforeEach, describe, expect, it, vi } from "vitest";
import { FS, SSH, type ConnectResult } from "./api";
import { connect, restoreWorkspace } from "./connect";
import { useApp, type Dialog } from "./store";
import { remote, target } from "./test/fixtures";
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
let sent: { password: string; passphrase: string }[];
function replies(...results: ConnectResult[]) {
  vi.mocked(SSH.Connect).mockImplementation((async (req: { password: string; passphrase: string }) => {
    sent.push({ password: req.password, passphrase: req.passphrase });
    return results.shift();
  }) as unknown as typeof SSH.Connect);
}

async function answer(value: string | null): Promise<Dialog> {
  const dialog = await vi.waitUntil(() => useApp.getState().dialog);
  dialog.resolve(value);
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
    expect(await answer("phrase")).toMatchObject({ title: "Passphrase for id_ed25519", secret: true });
    expect(await answer("secret")).toMatchObject({ title: "Password for me@box", secret: true });
    expect(await connecting).toBe(remote);
    expect(sent).toEqual([
      { password: "", passphrase: "" },
      { password: "", passphrase: "phrase" },
      { password: "secret", passphrase: "phrase" },
    ]);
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
    vi.mocked(FS.ReadFile).mockResolvedValue({ path: "", content: "package a", mtime: 1, size: 9, binary: false, tooLarge: false });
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

  it("does nothing in a new window", async () => {
    remember({ ...target, label: "me@box", root: "/srv/app" });
    window.history.replaceState(null, "", "/?new");
    await restoreWorkspace();
    expect(SSH.Connect).not.toHaveBeenCalled();
    expect(useApp.getState().restoring).toBeNull();
  });
});
