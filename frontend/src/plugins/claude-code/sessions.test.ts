import { beforeEach, describe, expect, it, vi } from "vitest";
import { FS, SSH, Shell, Term } from "../../api";
import { termKey, useApp } from "../../store";
import * as terminals from "../../terminals";
import { remote, target, termTab } from "../../test/fixtures";
import { createAPI } from "../api";
import { INSTALL_COMMAND, forgetClaude, isClaudeTab, openClaude, removeAllClaudeSessions, removeClaudeSession, resumeClaude } from "./sessions";

vi.mock("../../buffers");
vi.mock("../../terminals");

const state = useApp.getState;
const api = createAPI("claude-code", []);

/** Clicks a button of the open dialog (null = dismiss it) once it appears. */
async function answer(id: string | null) {
  const dialog = await vi.waitUntil(() => state().dialog);
  if (dialog.kind === "confirm" && id && !dialog.buttons.some((b) => b.id === id)) throw new Error(`no button ${id}`);
  dialog.resolve(id);
}

beforeEach(() => {
  vi.resetAllMocks();
  forgetClaude();
  for (const fn of [SSH.Disconnect, Term.Close, Term.Open]) vi.mocked(fn).mockResolvedValue(undefined);
  vi.mocked(terminals.create).mockReturnValue({ cols: 80, rows: 24 });
  useApp.setState({ ...useApp.getInitialState(), conn: remote, target, root: "/repo" }, true);
});

describe("Claude sessions", () => {
  const id = "0a68c73b-7b5a-4554-a5aa-f3098d635b68";

  it("resumes a session in a tab of the main area, named after it", async () => {
    await resumeClaude(api, { id, title: "Fix the build" });
    const tab = state().terms[0];
    expect(tab).toMatchObject({ kind: "remote", title: "Fix the build", session: id, place: "editor", tag: "claude", icon: "sparkle" });
    expect(Term.Open).toHaveBeenCalledWith(expect.objectContaining({ kind: "remote", connId: "c1", cwd: "/repo", command: `claude --resume ${id}` }));
    expect(state().active).toBe(termKey(tab.id));
    expect(isClaudeTab(tab)).toBe(true);
  });

  it("runs on this Mac in a local folder", async () => {
    useApp.setState({ conn: { ...remote, id: "local" }, target: null });
    await resumeClaude(api, { id, title: "t" });
    expect(Term.Open).toHaveBeenCalledWith(expect.objectContaining({ kind: "local", connId: "", cwd: "/repo" }));
  });

  it("shows the tab already running the session instead of starting another", async () => {
    useApp.setState({ terms: [termTab("t1", { session: id, place: "panel" })], terminalOpen: false });
    await resumeClaude(api, { id, title: "t" });
    expect(Term.Open).not.toHaveBeenCalled();
    expect(state()).toMatchObject({ activeTerm: "t1", terminalOpen: true });
    expect(terminals.focus).toHaveBeenCalledWith("t1");
  });

  it("starts it again when its tab has ended", async () => {
    useApp.setState({ terms: [termTab("t1", { session: id, exited: true })] });
    await resumeClaude(api, { id, title: "t" });
    expect(Term.Open).toHaveBeenCalledTimes(1);
    expect(state().terms).toHaveLength(2);
  });

  it("removes a session once the user agrees, closing its tab first", async () => {
    useApp.setState({ terms: [termTab("t1", { session: id }), termTab("t2")] });
    let removing = removeClaudeSession(api, { id, title: "Fix the build" });
    await answer("cancel");
    expect(await removing).toBe(false);
    expect(FS.DeleteClaudeSession).not.toHaveBeenCalled();

    removing = removeClaudeSession(api, { id, title: "Fix the build" });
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
    const removing = removeClaudeSession(api, { id, title: "t" });
    expect(state().dialog).toMatchObject({ message: expect.not.stringContaining("tab") });
    await answer("remove");
    expect(await removing).toBe(false);
    expect(state().toast).toMatchObject({ text: expect.stringContaining("read-only"), error: true });
  });

  it("removes all sessions, closing the Claude tabs of the workspace", async () => {
    vi.mocked(FS.DeleteClaudeSessions).mockResolvedValue(3);
    useApp.setState({
      terms: [termTab("t1", { session: id, tag: "claude" }), termTab("t2", { tag: "claude" }), termTab("t3"), termTab("t4", { tag: "claude", kind: "local" })],
    });
    let removing = removeAllClaudeSessions(api);
    expect(state().dialog).toMatchObject({ message: expect.stringContaining("Every Claude session of repo") });
    expect(state().dialog).toMatchObject({ message: expect.stringContaining("The 2 open Claude tabs are closed.") });
    await answer(null);
    expect(await removing).toBe(false);

    removing = removeAllClaudeSessions(api);
    await answer("remove");
    expect(await removing).toBe(true);
    expect(FS.DeleteClaudeSessions).toHaveBeenCalledWith("c1", "/repo");
    expect(state().terms.map((t) => t.id)).toEqual(["t3", "t4"]);
    expect(state().toast).toMatchObject({ text: "Removed 3 Claude sessions.", error: false });

    vi.mocked(FS.DeleteClaudeSessions).mockResolvedValue(1);
    useApp.setState({ terms: [termTab("t5", { tag: "claude" })] });
    removing = removeAllClaudeSessions(api);
    expect(state().dialog).toMatchObject({ message: expect.stringContaining("The open Claude tab is closed.") });
    await answer("remove");
    await removing;
    expect(state().toast?.text).toBe("Removed 1 Claude session.");
  });

  it("says so when not all sessions could be removed", async () => {
    vi.mocked(FS.DeleteClaudeSessions).mockRejectedValue(new Error("read-only"));
    const removing = removeAllClaudeSessions(api);
    expect(state().dialog).toMatchObject({ message: expect.not.stringContaining("tab") });
    await answer("remove");
    expect(await removing).toBe(true);
    expect(state().toast).toMatchObject({ text: expect.stringContaining("read-only"), error: true });
  });

  it("removes nothing without an open folder", async () => {
    useApp.setState({ root: null });
    expect(await removeClaudeSession(api, { id, title: "t" })).toBe(false);
    expect(await removeAllClaudeSessions(api)).toBe(false);
    expect(state().dialog).toBeNull();
  });

  it("tells Claude tabs from shells", () => {
    expect(isClaudeTab(termTab("t1", { tag: "claude" }))).toBe(true);
    expect(isClaudeTab(termTab("t1", { title: "claude" }))).toBe(false);
  });

  it("opens Claude Code in the panel, or the main area", async () => {
    await openClaude(api);
    await openClaude(api, "editor");
    expect(state().terms).toMatchObject([
      { title: "claude", place: "panel", tag: "claude", icon: "sparkle" },
      { title: "claude", place: "editor", tag: "claude" },
    ]);
    expect(Term.Open).toHaveBeenCalledWith(expect.objectContaining({ command: "claude", cwd: "/repo", kind: "remote" }));
  });
});

describe("finding Claude Code", () => {
  const id = "0a68c73b-7b5a-4554-a5aa-f3098d635b68";
  const found = (stdout: string) => vi.mocked(Shell.Run).mockResolvedValue({ code: 0, stdout, stderr: "" });
  const missing = () => vi.mocked(Shell.Run).mockResolvedValue({ code: 1, stdout: "", stderr: "" });

  it("looks for it where the workspace is, once per connection", async () => {
    found("claude\n");
    await openClaude(api);
    await openClaude(api);
    expect(Shell.Run).toHaveBeenCalledTimes(1);
    expect(Shell.Run).toHaveBeenCalledWith("c1", expect.objectContaining({ command: "sh", args: ["-c", expect.stringContaining("command -v claude")] }));
    expect(Term.Open).toHaveBeenCalledWith(expect.objectContaining({ command: "claude" }));
  });

  it("runs it by its path when it isn't on PATH, in a tab still named claude", async () => {
    found("/home/al ice/.local/bin/claude\n");
    await resumeClaude(api, { id, title: "Fix" });
    await openClaude(api);
    expect(Term.Open).toHaveBeenCalledWith(expect.objectContaining({ command: `'/home/al ice/.local/bin/claude' --resume ${id}` }));
    expect(Term.Open).toHaveBeenLastCalledWith(expect.objectContaining({ command: "'/home/al ice/.local/bin/claude'" }));
    expect(state().terms.map((t) => t.title)).toEqual(["Fix", "claude"]);
  });

  it("quotes a path with a quote in it", async () => {
    found("/o'neil/claude");
    await openClaude(api);
    expect(Term.Open).toHaveBeenCalledWith(expect.objectContaining({ command: `'/o'\\''neil/claude'` }));
  });

  it("offers to install it when it's missing, then runs it in the same terminal", async () => {
    missing();
    const opening = openClaude(api, "editor");
    const dialog = await vi.waitUntil(() => state().dialog);
    expect(dialog).toMatchObject({ title: "Claude Code isn't installed", message: expect.stringContaining("on me@box"), detail: INSTALL_COMMAND });
    await answer("install");
    await opening;
    expect(Term.Open).toHaveBeenCalledWith(expect.objectContaining({ kind: "remote", command: `${INSTALL_COMMAND} && "$HOME/.local/bin/claude"` }));
    expect(state().terms[0]).toMatchObject({ title: "claude", place: "editor", tag: "claude" });
  });

  it("installs it before resuming a session", async () => {
    missing();
    const resuming = resumeClaude(api, { id, title: "Fix" });
    await answer("install");
    await resuming;
    expect(Term.Open).toHaveBeenCalledWith(expect.objectContaining({ command: `${INSTALL_COMMAND} && "$HOME/.local/bin/claude" --resume ${id}` }));
    expect(state().terms[0]).toMatchObject({ title: "Fix", session: id });
  });

  it("opens nothing when the install is declined, and asks again next time", async () => {
    missing();
    let opening = openClaude(api);
    await answer("cancel");
    await opening;
    opening = openClaude(api);
    await answer(null);
    await opening;
    expect(Shell.Run).toHaveBeenCalledTimes(2);
    expect(Term.Open).not.toHaveBeenCalled();
  });

  it("runs claude as before when it can't be checked", async () => {
    vi.mocked(Shell.Run).mockRejectedValueOnce(new Error("timed out")).mockResolvedValueOnce({ code: 2, stdout: "", stderr: "odd" });
    await openClaude(api);
    await openClaude(api);
    useApp.setState({ conn: null });
    await openClaude(api);
    expect(vi.mocked(Term.Open).mock.calls.map(([o]) => o.command)).toEqual(["claude", "claude", "claude"]);
    expect(Shell.Run).toHaveBeenCalledTimes(2);
  });
});
