import { act, render, screen } from "@testing-library/react";
import { beforeEach, expect, it, vi } from "vitest";
import { FS, Shell, Term } from "../api";
import { useApp } from "../store";
import * as terminals from "../terminals";
import { content, entry, remote, target, termTab } from "../test/fixtures";
import { createAPI, type Disposer } from "./api";
import { registerLanguage } from "./languages";
import { useContributions } from "./registry";

vi.mock("../terminals");
vi.mock("./languages");

beforeEach(() => {
  vi.mocked(terminals.create).mockReturnValue({ cols: 80, rows: 24 });
  vi.mocked(Term.Open).mockResolvedValue(undefined);
  useApp.setState({ ...useApp.getInitialState(), conn: remote, target, root: "/repo" }, true);
  useContributions.setState(useContributions.getInitialState(), true);
});

it("tracks what a plugin registers, and undoes each once", () => {
  const disposers: Disposer[] = [];
  const api = createAPI("p", disposers);
  expect(api).toMatchObject({ apiVersion: 1, pluginId: "p" });
  expect(api.React.createElement).toBeTypeOf("function");
  const off = api.sidebar.registerView({ id: "v", title: "V", icon: "folder", render: () => null });
  api.statusBar.registerItem({ id: "s", label: "S", run: () => {} });
  api.terminalPanel.registerButton({ id: "t", label: "T", run: () => {} });
  api.sessions.registerOption({ id: "o", label: "O", run: () => {} });
  expect(disposers).toHaveLength(4);
  off();
  off();
  expect(useContributions.getState().sidebarViews).toEqual([]);
  for (const d of disposers) d();
  const s = useContributions.getState();
  expect([s.statusItems, s.terminalButtons, s.sessionOptions].flat()).toEqual([]);
});

it("opens and closes the plugin's own pages", () => {
  const disposers: Disposer[] = [];
  const api = createAPI("p", disposers);
  const other = createAPI("q", []);
  expect(() => api.pages.open("graphs")).toThrow('There is no page "graphs"');
  api.pages.register({ id: "graphs", title: "Graphs", render: () => null });
  expect(() => other.pages.register({ id: "graphs", title: "Mine", render: () => null })).toThrow("already uses");
  expect(() => other.pages.open("graphs")).toThrow("There is no page");
  expect(useApp.getState().pages).toEqual([]);

  api.pages.open("graphs");
  expect(useApp.getState()).toMatchObject({ pages: ["page:graphs"], active: "page:graphs" });
  other.pages.close("graphs");
  expect(useApp.getState().pages).toEqual(["page:graphs"]);
  api.pages.close("graphs");
  api.pages.close("graphs");
  expect(useApp.getState()).toMatchObject({ pages: [], active: null });

  // Its tab goes with the plugin.
  api.pages.open("graphs");
  for (const d of disposers) d();
  expect(useApp.getState().pages).toEqual([]);
});

it("registers language servers, and takes them away with the plugin", () => {
  const disposers: Disposer[] = [];
  const api = createAPI("p", disposers);
  const spec = { id: "pls", name: "pls", languages: ["php"], command: "intelephense", args: ["--stdio"] };
  api.languages.registerServer(spec);
  expect(() => api.languages.registerServer(spec)).toThrow('already uses the id "pls"');
  expect(disposers).toHaveLength(1);
  disposers[0]();
  // Free again once it is gone.
  createAPI("q", disposers).languages.registerServer(spec);
  disposers[1]();
});

it("registers file types, and takes them away with the plugin", () => {
  const off = vi.fn<() => void>();
  vi.mocked(registerLanguage).mockReturnValue(off);
  const disposers: Disposer[] = [];
  const spec = { id: "objective-c", extensions: [".mm"] };
  createAPI("p", disposers).languages.register(spec);
  expect(registerLanguage).toHaveBeenCalledExactlyOnceWith(spec);
  expect(disposers).toHaveLength(1);
  disposers[0]();
  expect(off).toHaveBeenCalledOnce();
});

it("opens terminals where the workspace is, and shows and closes them", async () => {
  const api = createAPI("p", []);
  await api.terminals.open({ command: "lazygit", icon: "branch", tag: "lazygit" });
  await api.terminals.open();
  expect(Term.Open).toHaveBeenCalledWith(expect.objectContaining({ kind: "remote", cwd: "/repo", command: "lazygit" }));
  const [lazy, shell] = api.terminals.list();
  expect(lazy).toMatchObject({ title: "lazygit", place: "panel", icon: "branch", tag: "lazygit" });
  expect(shell.title).toBe("me@box (2)");

  useApp.setState({ terminalOpen: false, activeTerm: shell.id });
  api.terminals.show(lazy.id);
  expect(useApp.getState()).toMatchObject({ activeTerm: lazy.id, terminalOpen: true });
  expect(terminals.focus).toHaveBeenCalledWith(lazy.id);
  api.terminals.show("missing");

  vi.mocked(Term.Close).mockResolvedValue(undefined);
  api.terminals.close(lazy.id);
  expect(api.terminals.list().map((t) => t.id)).toEqual([shell.id]);
});

it("reads files of the workspace's machine", async () => {
  const api = createAPI("p", []);
  vi.mocked(FS.ListDir).mockResolvedValue([entry("/repo/a")]);
  vi.mocked(FS.ReadFile).mockResolvedValue(content("hi"));
  expect(await api.fs.listDir("/repo")).toEqual([entry("/repo/a")]);
  expect(FS.ListDir).toHaveBeenCalledWith("c1", "/repo");
  expect((await api.fs.readFile("/repo/a")).content).toBe("hi");
  vi.mocked(FS.ListDir).mockResolvedValue(null);
  expect(await api.fs.listDir("/empty")).toEqual([]);

  useApp.setState({ conn: null });
  await expect(api.fs.readFile("/repo/a")).rejects.toThrow("Not connected");
});

it("runs commands where the workspace is", async () => {
  const api = createAPI("p", []);
  vi.mocked(Shell.Run).mockResolvedValue({ code: 0, stdout: "out", stderr: "" });
  expect(await api.exec("docker", ["ps"])).toEqual({ code: 0, stdout: "out", stderr: "" });
  expect(Shell.Run).toHaveBeenCalledWith("c1", { command: "docker", args: ["ps"], dir: "/repo", stdin: "", timeoutMs: 0 });

  await api.exec("cat", undefined, { cwd: "/tmp", stdin: "hi", timeout: 500 });
  expect(Shell.Run).toHaveBeenLastCalledWith("c1", { command: "cat", args: [], dir: "/tmp", stdin: "hi", timeoutMs: 500 });

  useApp.setState({ root: null });
  await api.exec("ls");
  expect(Shell.Run).toHaveBeenLastCalledWith("c1", { command: "ls", args: [], dir: "", stdin: "", timeoutMs: 0 });

  useApp.setState({ conn: null });
  await expect(api.exec("ls")).rejects.toThrow("Not connected");
});

it("tells where the workspace is, also to components", () => {
  const api = createAPI("p", []);
  expect(api.workspace()).toEqual({ connId: "c1", root: "/repo", remote: true, where: "me@box" });

  function Where() {
    const ws = api.useWorkspace();
    const terms = api.useTerminals();
    return (
      <span>
        {ws.where}:{ws.root}:{terms.length}
      </span>
    );
  }
  render(<Where />);
  expect(screen.getByText("me@box:/repo:0")).toBeInTheDocument();
  act(() => useApp.setState({ conn: { ...remote, id: "local", label: "This Mac" }, root: "/src", terms: [termTab("t")] }));
  expect(screen.getByText("this Mac:/src:1")).toBeInTheDocument();
  expect(api.workspace()).toEqual({ connId: "local", root: "/src", remote: false, where: "this Mac" });
});

it("gives the app's feedback", async () => {
  const api = createAPI("p", []);
  api.toast("Hello");
  expect(useApp.getState().toast).toMatchObject({ text: "Hello", error: false });
  const asking = api.confirm("Sure?", "Really", [{ id: "yes", label: "Yes" }]);
  const dialog = useApp.getState().dialog;
  expect(dialog).toMatchObject({ title: "Sure?", message: "Really" });
  if (dialog?.kind === "confirm") dialog.resolve("yes");
  expect(await asking).toBe("yes");
});
