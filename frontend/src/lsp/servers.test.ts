// Runs against the real Monaco and buffers, as the open files are Monaco's models.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { FS, LSP, Term } from "../api";
import * as buffers from "../buffers";
import { monaco } from "../monaco-setup";
import { isLocal, useApp } from "../store";
import { content, openFileTab, remote, target } from "../test/fixtures";
import { fakeServer, flush } from "../test/lsp";
import * as terminals from "../terminals";
import { registerLanguage } from "../plugins/languages";
import type { ServerSpec } from "./client";
import { installWorkerFallback } from "./fallback";
import { buildCommand, DOCKER_PATHS, runtimeOf, setRuntime } from "./runtime";
import { opener, registerServer, resetLanguageServers, retry, startLanguageServers, useLanguageServers } from "./servers";

vi.mock("../monaco-setup", async () => ({ monaco: await import("monaco-editor/editor/editor.api") }));
vi.mock("../terminals");

monaco.languages.register({ id: "go", extensions: [".go"] });

const spec: ServerSpec = {
  id: "gopls",
  name: "gopls",
  languages: ["go"],
  command: "gopls",
  paths: ["$HOME/go/bin"],
  install: { command: "go install golang.org/x/tools/gopls@latest", label: "Install gopls" },
};

const main = "/repo/main.go";
const uri = "file:///repo/main.go";
const servers = () => useLanguageServers.getState().servers;
const open = (path: string, text = "package main\n") => {
  buffers.create(path, text, () => {});
  useApp.setState((s) => ({ files: [...s.files, openFileTab(path)] }));
};
const markers = () => monaco.editor.getModelMarkers({ resource: monaco.Uri.from({ scheme: "remote", path: main }) });

let disposers: (() => void)[] = [];
const lastStart = () => vi.mocked(LSP.Start).mock.calls[vi.mocked(LSP.Start).mock.calls.length - 1][0].id;

beforeEach(() => {
  vi.mocked(LSP.Stop).mockResolvedValue(undefined);
  vi.mocked(Term.Open).mockResolvedValue(undefined);
  vi.mocked(terminals.create).mockReturnValue({ cols: 80, rows: 24 });
  useApp.setState({ ...useApp.getInitialState(), conn: remote, target, root: "/repo" });
  startLanguageServers();
});

afterEach(() => {
  // Closing the workspace stops its servers.
  useApp.setState(useApp.getInitialState());
  for (const d of disposers.splice(0)) d();
  for (const m of monaco.editor.getModels()) buffers.dispose(m.uri.path);
  for (const m of monaco.editor.getModels()) m.dispose();
  resetLanguageServers();
});

const register = (s: Partial<ServerSpec> = {}) => {
  const d = registerServer("go", { ...spec, ...s });
  disposers.push(d);
  return d;
};

describe("starting servers", () => {
  it("starts a server the first time a file of its language opens", async () => {
    const server = fakeServer();
    register();
    open("/repo/notes.txt");
    await flush();
    expect(server.started).toHaveLength(0);

    open(main);
    open("/repo/other.go");
    await vi.waitFor(() => expect(servers()).toMatchObject([{ name: "gopls", state: "ready", where: "me@box" }]));
    expect(server.started).toEqual([expect.objectContaining({ connId: "c1", root: "/repo", command: "gopls", paths: ["$HOME/go/bin"] })]);
    expect(server.calls("textDocument/didOpen").map((m) => m.params.textDocument.uri)).toEqual([uri, "file:///repo/other.go"]);
  });

  it("starts for files already open when the plugin registers", async () => {
    const server = fakeServer();
    open(main);
    await flush();
    register();
    await vi.waitFor(() => expect(server.calls("textDocument/didOpen")).toHaveLength(1));
  });

  it("refuses servers it can't run", () => {
    register();
    expect(() => registerServer("x", { ...spec })).toThrow('already uses the id "gopls"');
    expect(() => registerServer("x", null as never)).toThrow("needs a server");
    expect(() => registerServer("x", { ...spec, id: "a", command: " " })).toThrow("needs a command");
    expect(() => registerServer("x", { ...spec, id: "a", name: 3 as never })).toThrow("needs a name");
    expect(() => registerServer("x", { ...spec, id: "a", languages: [] })).toThrow("languages it serves");
    expect(() => registerServer("x", { ...spec, id: "a", languages: [1] as never })).toThrow("languages it serves");
    expect(() => registerServer("x", { ...spec, id: "a", languageIds: null as never })).toThrow("languageIds");
    expect(() => registerServer("x", { ...spec, id: "a", languageIds: "x" as never })).toThrow("languageIds");
    expect(() => registerServer("x", { ...spec, id: "a", languageIds: { ".x": 1 } as never })).toThrow("languageIds");
  });

  it("keeps its own copy of the server's language ids", async () => {
    const server = fakeServer();
    const languageIds: Record<string, string> = { ".go": "golang" };
    register({ languageIds });
    languageIds[".go"] = "changed";
    open(main);
    await vi.waitFor(() => expect(server.calls("textDocument/didOpen")).toHaveLength(1));
    expect(server.calls("textDocument/didOpen")[0].params.textDocument.languageId).toBe("golang");
  });
});

describe("documents", () => {
  it("passes edits, saves and closes on", async () => {
    const server = fakeServer();
    register();
    open(main);
    await vi.waitFor(() => expect(server.calls("textDocument/didOpen")).toHaveLength(1));
    const { model } = buffers.get(main)!;
    model.applyEdits([{ range: new monaco.Range(1, 1, 1, 1), text: "// x\n" }]);
    buffers.markSaved(main, model.getAlternativeVersionId());
    buffers.markSaved("/repo/gone.go", 1);
    buffers.dispose(main);
    await flush();
    expect(server.calls("textDocument/didChange")[0].params.contentChanges[0].text).toBe("// x\n");
    expect(server.calls("textDocument/didSave")).toHaveLength(1);
    expect(server.calls("textDocument/didClose")[0].params).toEqual({ textDocument: { uri } });
  });

  it("follows a file whose language changes, as when a plugin adds its type", async () => {
    const server = fakeServer();
    register();
    const path = "/repo/main.golike";
    open(path);
    await flush();
    expect(server.started).toHaveLength(0);

    const off = registerLanguage({ id: "go", extensions: [".golike"] });
    disposers.push(off);
    await vi.waitFor(() => expect(server.calls("textDocument/didOpen")).toHaveLength(1));
    expect(server.calls("textDocument/didOpen")[0].params.textDocument).toMatchObject({ uri: `file://${path}`, languageId: "go" });

    off();
    await flush();
    expect(server.calls("textDocument/didClose").map((m) => m.params.textDocument.uri)).toEqual([`file://${path}`]);
    // The server is running already.
    disposers.push(registerLanguage({ id: "go", extensions: [".golike"] }));
    await flush();
    expect(server.calls("textDocument/didOpen")).toHaveLength(2);
    expect(server.started).toHaveLength(1);
  });

  it("leaves previews of other files out", async () => {
    const server = fakeServer();
    register();
    open(main);
    await vi.waitFor(() => expect(server.calls("textDocument/didOpen")).toHaveLength(1));
    monaco.editor.createModel("package fmt", undefined, monaco.Uri.from({ scheme: "remote", path: "/go/src/fmt/print.go" }));
    await flush();
    expect(server.calls("textDocument/didOpen")).toHaveLength(1);
  });
});

describe("diagnostics", () => {
  const diag = (severity: number, message = "x") => ({ range: { start: { line: 0, character: 0 }, end: { line: 0, character: 1 } }, severity, message });

  it("shows squiggles and counts problems, until the server stops", async () => {
    const server = fakeServer();
    register();
    open(main);
    await vi.waitFor(() => expect(servers()[0]?.state).toBe("ready"));
    await server.notify("textDocument/publishDiagnostics", { uri, diagnostics: [diag(1, "undefined: x"), diag(2), diag(2)] });
    await server.notify("textDocument/publishDiagnostics", { uri: "untitled:x", diagnostics: [diag(1)] });
    expect(markers().map((m) => m.message)).toEqual(["undefined: x", "x", "x"]);
    expect(Object.values(useLanguageServers.getState().problems[main])).toEqual([{ errors: 1, warnings: 2 }]);

    await server.notify("textDocument/publishDiagnostics", { uri, diagnostics: [] });
    expect(markers()).toEqual([]);
    expect(useLanguageServers.getState().problems).toEqual({});

    await server.notify("textDocument/publishDiagnostics", { uri, diagnostics: [diag(1)] });
    useApp.setState({ conn: null }); // connection lost
    await vi.waitFor(() => expect(markers()).toEqual([]));
    expect(useLanguageServers.getState().problems).toEqual({});
    expect(servers()).toEqual([]);
  });

  it("shows diagnostics of a file once it opens", async () => {
    const server = fakeServer();
    register();
    open(main);
    await vi.waitFor(() => expect(servers()[0]?.state).toBe("ready"));
    const other = "/repo/util.go";
    await server.notify("textDocument/publishDiagnostics", { uri: "file:///repo/util.go", diagnostics: [diag(1, "later")] });
    // Monaco keeps markers by address: a model made after they were set shows them anyway,
    // so this checks that they are there, not who put them there.
    open(other);
    await flush();
    expect(monaco.editor.getModelMarkers({ resource: monaco.Uri.from({ scheme: "remote", path: other }) }).map((m) => m.message)).toEqual(["later"]);
  });

  it("passes the server's messages on as toasts", async () => {
    const server = fakeServer();
    register();
    open(main);
    await vi.waitFor(() => expect(servers()[0]?.state).toBe("ready"));
    await server.notify("window/showMessage", { type: 1, message: "no go.mod" });
    expect(useApp.getState().toast).toMatchObject({ text: "gopls: no go.mod", error: true });
  });
});

describe("Monaco's own worker", () => {
  // Stands in for Monaco's TypeScript worker: a provider it registers, and its settings.
  const registered: Record<string, unknown>[] = [];
  const languages = { registerHoverProvider: (_s: unknown, p: Record<string, unknown>) => registered.push(p) };
  const defaults = { typescript: { getDiagnosticsOptions: () => ({}), setDiagnosticsOptions: vi.fn<(o: object) => void>() } };
  installWorkerFallback(languages as never, defaults);
  monaco.languages.register({ id: "typescript", extensions: [".ts"] });
  languages.registerHoverProvider("typescript", { provideHover: () => "worker" });
  const hover = (m: monaco.editor.ITextModel) => (registered[0].provideHover as (m: monaco.editor.ITextModel) => unknown)(m);
  const checks = defaults.typescript.setDiagnosticsOptions;

  it("answers until the server is ready, and again once it stops", async () => {
    const server = fakeServer();
    register({ id: "tsls", languages: ["typescript"] });
    open("/repo/a.ts", "let a = 1;\n");
    const { model } = buffers.get("/repo/a.ts")!;
    const preview = monaco.editor.createModel("", undefined, monaco.Uri.from({ scheme: "remote", path: "/lib/b.ts" }));
    expect(hover(model)).toBe("worker");

    await vi.waitFor(() => expect(server.calls("textDocument/didOpen")).toHaveLength(1));
    expect(hover(model)).toBeNull();
    // A file the server doesn't have open, such as a preview, is still the worker's.
    expect(hover(preview)).toBe("worker");
    expect(checks).toHaveBeenLastCalledWith({ noSemanticValidation: true, noSyntaxValidation: true, noSuggestionDiagnostics: true });

    useApp.setState({ conn: null });
    await vi.waitFor(() => expect(servers()).toEqual([]));
    expect(hover(model)).toBe("worker");
    expect(checks).toHaveBeenLastCalledWith({});
  });

  it("answers for features the server doesn't offer", async () => {
    const server = fakeServer({ initialize: () => ({ capabilities: { textDocumentSync: 1 } }) });
    register({ id: "tsls", languages: ["typescript"] });
    open("/repo/a.ts", "let a = 1;\n");
    await vi.waitFor(() => expect(server.calls("textDocument/didOpen")).toHaveLength(1));
    expect(hover(buffers.get("/repo/a.ts")!.model)).toBe("worker");
  });
});

describe("the workspace", () => {
  it("stops servers when it closes, and starts them again in the next", async () => {
    const server = fakeServer();
    register();
    open(main);
    await vi.waitFor(() => expect(servers()[0]?.state).toBe("ready"));
    const first = server.last();
    useApp.setState({ conn: null, root: null });
    await vi.waitFor(() => expect(LSP.Stop).toHaveBeenCalledWith(first));
    expect(server.calls("shutdown")).toHaveLength(1);

    useApp.setState({ conn: { ...remote, id: "c2" }, root: "/repo" });
    await vi.waitFor(() => expect(servers()[0]?.state).toBe("ready"));
    expect(server.started[1]).toMatchObject({ connId: "c2" });
    // The same root and connection again changes nothing.
    useApp.setState({ conn: { ...remote, id: "c2" } });
    await flush();
    expect(server.started).toHaveLength(2);
  });

  it("names this Mac for local folders", async () => {
    fakeServer();
    useApp.setState({ conn: { ...remote, id: "local", label: "This Mac" }, target: null });
    expect(isLocal(useApp.getState().conn)).toBe(true);
    register();
    open(main);
    await vi.waitFor(() => expect(servers()[0]).toMatchObject({ where: "this Mac" }));
  });

  it("stops a server when its plugin goes", async () => {
    const server = fakeServer();
    const dispose = register();
    open(main);
    await vi.waitFor(() => expect(servers()[0]?.state).toBe("ready"));
    dispose();
    dispose();
    await vi.waitFor(() => expect(LSP.Stop).toHaveBeenCalledWith(server.last()));
    expect(servers()).toEqual([]);
  });
});

describe("a server that isn't installed", () => {
  async function missing(s: Partial<ServerSpec> = {}) {
    const server = fakeServer({ initialize: () => new Promise(() => {}) });
    register(s);
    open(main);
    await vi.waitFor(() => expect(server.started).toHaveLength(1));
    await flush();
    await server.exit(127);
    return server;
  }

  it("offers to install it, and starts it once installed", async () => {
    const server = await missing();
    const dialog = await vi.waitUntil(() => useApp.getState().dialog);
    expect(dialog).toMatchObject({ kind: "confirm", title: "gopls isn't installed", message: "gopls isn't installed on me@box. Install it?", detail: spec.install!.command });
    expect(servers()[0].state).toBe("missing");
    dialog.resolve("install");
    await vi.waitFor(() => expect(useApp.getState().terms).toHaveLength(1));
    const term = useApp.getState().terms[0];
    expect(term).toMatchObject({ kind: "remote", title: "Install gopls" });
    expect(Term.Open).toHaveBeenCalledWith(expect.objectContaining({ command: spec.install!.command }));

    // The install ends; gopls is there now.
    vi.mocked(LSP.Which).mockResolvedValue("/home/me/go/bin/gopls");
    server.started.length = 0;
    fakeServer();
    useApp.setState((s) => ({ terms: s.terms.map((t) => ({ ...t, exited: true })) }));
    await vi.waitFor(() => expect(servers()[0]?.state).toBe("ready"));
    expect(LSP.Which).toHaveBeenCalledWith("c1", "gopls", ["$HOME/go/bin"]);
  });

  it("offers each of two servers for a language, one after the other", async () => {
    const server = fakeServer({ initialize: () => new Promise(() => {}) });
    register();
    register({ id: "lint", name: "golangci-lint" });
    open(main);
    await vi.waitFor(() => expect(server.started).toHaveLength(2));
    await flush();
    for (const proc of server.procs()) await server.exit(127, "", proc);
    const first = await vi.waitUntil(() => useApp.getState().dialog);
    expect(first.title).toBe("gopls isn't installed");
    first.resolve("later");
    expect(useApp.getState().dialog?.title).toBe("golangci-lint isn't installed");
    useApp.getState().dialog!.resolve("later");
    expect(useApp.getState().dialog).toBeNull();
  });

  it("asks once, and again when its entry is clicked", async () => {
    await missing();
    (await vi.waitUntil(() => useApp.getState().dialog)).resolve("later");
    await flush();
    expect(servers()[0].state).toBe("missing");

    // Another workspace on the same connection doesn't ask again.
    useApp.setState({ root: "/other" });
    await vi.waitFor(() => expect(servers()[0]?.state).toBe("starting"));
    await (await import("../test/wails-runtime")).emit("lsp:exit", { id: lastStart(), code: 127, stderr: "", error: "" });
    await flush();
    expect(useApp.getState().dialog).toBeNull();

    retry(servers()[0].key);
    expect(await vi.waitUntil(() => useApp.getState().dialog)).toMatchObject({ title: "gopls isn't installed" });
  });

  it("says when it still isn't there after the install", async () => {
    await missing();
    (await vi.waitUntil(() => useApp.getState().dialog)).resolve("install");
    await vi.waitFor(() => expect(useApp.getState().terms).toHaveLength(1));
    vi.mocked(LSP.Which).mockResolvedValue("");
    useApp.setState({ terms: [] }); // closed when it ended
    await vi.waitFor(() => expect(useApp.getState().toast).toMatchObject({ text: "gopls still isn't installed on me@box.", error: true }));
    expect(servers()[0].state).toBe("missing");
  });

  it("says when it can't check", async () => {
    await missing();
    (await vi.waitUntil(() => useApp.getState().dialog)).resolve("install");
    await vi.waitFor(() => expect(useApp.getState().terms).toHaveLength(1));
    vi.mocked(LSP.Which).mockRejectedValue(new Error("not connected"));
    useApp.setState({ terms: [] });
    await vi.waitFor(() => expect(useApp.getState().toast).toMatchObject({ text: "Cannot check for gopls: not connected", error: true }));
  });

  it("says it isn't installed when the plugin can't install it", async () => {
    await missing({ install: undefined });
    await vi.waitFor(() => expect(useApp.getState().toast).toMatchObject({ text: "gopls isn't installed on me@box.", error: true }));
    expect(useApp.getState().dialog).toBeNull();
  });

  it("doesn't install for a workspace that closed meanwhile", async () => {
    await missing();
    const dialog = await vi.waitUntil(() => useApp.getState().dialog);
    useApp.setState({ conn: null, root: null });
    dialog.resolve("install");
    await flush();
    expect(useApp.getState().terms).toEqual([]);
  });
});

describe("running in Docker", () => {
  const docker = { image: "matrix-lsp/gopls", dockerfile: "FROM golang:latest\nRUN go install golang.org/x/tools/gopls@latest\n" };
  const build = buildCommand(docker);
  const dialog = () => vi.waitUntil(() => useApp.getState().dialog);
  const lastOpts = () => vi.mocked(LSP.Start).mock.calls[vi.mocked(LSP.Start).mock.calls.length - 1][0];

  async function missing(s: Partial<ServerSpec> = {}) {
    const server = fakeServer({ initialize: () => new Promise(() => {}) });
    register({ docker, ...s });
    open(main);
    await vi.waitFor(() => expect(server.started).toHaveLength(1));
    await flush();
    await server.exit(127);
    return server;
  }

  /** The server starts again and becomes ready, wherever it now runs. */
  async function readyAgain() {
    fakeServer();
    await vi.waitFor(() => expect(servers()[0]?.state).toBe("ready"));
  }

  const endInstall = () => useApp.setState((s) => ({ terms: s.terms.map((t) => ({ ...t, exited: true })) }));

  it("refuses Docker settings it can't use", () => {
    const bad: [unknown, string][] = [
      [null, "says how to run it in Docker"],
      [{ dockerfile: "FROM x" }, "needs an image"],
      [{ image: "img", dockerfile: " " }, "needs a Dockerfile"],
      [{ image: "--privileged", dockerfile: "FROM x" }, "isn't an image"],
      [{ image: "img", dockerfile: "FROM x", command: "" }, "can't be empty"],
      [{ image: "img", dockerfile: "FROM x", args: [1] }, "lists of strings"],
      [{ image: "img", dockerfile: "FROM x", volumes: "a:b" }, "lists of strings"],
      [{ image: "img", dockerfile: "FROM x", env: { A: 1 } }, "maps names to strings"],
      [{ image: "img", dockerfile: "FROM x", env: null }, "maps names to strings"],
    ];
    for (const [d, message] of bad) expect(() => register({ docker: d as never })).toThrow(message);
  });

  it("keeps its own copy of the Docker settings", async () => {
    const own = { image: "img", dockerfile: "FROM x", args: ["a"], volumes: ["v:/v"], env: { A: "1" } };
    setRuntime("gopls", "me@box", "docker");
    const server = fakeServer();
    register({ docker: own });
    own.args.push("b");
    own.volumes.push("w:/w");
    own.env.A = "2";
    open(main);
    await vi.waitFor(() => expect(server.started).toHaveLength(1));
    expect(server.started[0]).toMatchObject({ args: ["a"], docker: { image: "img", volumes: ["v:/v"], env: { A: "1" } } });
  });

  it("offers to install the server or run it in Docker, and builds its image when Docker is picked", async () => {
    await missing();
    const d = await dialog();
    expect(d).toMatchObject({
      title: "gopls isn't installed",
      message: "gopls isn't installed on me@box. Install it there, or run it in Docker?",
      detail: `On me@box: ${spec.install!.command}\nIn Docker: ${build}`,
    });
    expect(d.kind === "confirm" && d.buttons.map((b) => [b.id, b.label, !!b.primary])).toEqual([
      ["install", "Install gopls", true],
      ["docker", "Run in Docker", false],
      ["later", "Not now", false],
    ]);
    vi.mocked(LSP.HasImage).mockResolvedValue(false);
    d.resolve("docker");
    await vi.waitFor(() => expect(useApp.getState().terms).toHaveLength(1));
    expect(useApp.getState().terms[0]).toMatchObject({ title: "Build gopls image" });
    expect(Term.Open).toHaveBeenCalledWith(expect.objectContaining({ command: build }));
    expect(LSP.HasImage).toHaveBeenCalledWith("c1", "matrix-lsp/gopls", DOCKER_PATHS);
    expect(runtimeOf("gopls", "me@box")).toBe("docker");

    // The image is built.
    vi.mocked(LSP.HasImage).mockResolvedValue(true);
    endInstall();
    await readyAgain();
    expect(lastOpts()).toMatchObject({ docker: { image: "matrix-lsp/gopls" } });
    expect(servers()[0]).toMatchObject({ runtime: "docker", docker: true });
  });

  it("runs it in Docker at once when the image is built already", async () => {
    await missing();
    vi.mocked(LSP.HasImage).mockResolvedValue(true);
    (await dialog()).resolve("docker");
    await readyAgain();
    expect(lastOpts()).toMatchObject({ docker: { image: "matrix-lsp/gopls" } });
    expect(useApp.getState().terms).toEqual([]);
  });

  it("says when Docker still can't run it after the build", async () => {
    await missing();
    vi.mocked(LSP.HasImage).mockResolvedValue(false);
    (await dialog()).resolve("docker");
    await vi.waitFor(() => expect(useApp.getState().terms).toHaveLength(1));
    useApp.setState({ terms: [] });
    await vi.waitFor(() =>
      expect(useApp.getState().toast).toMatchObject({ text: "gopls still can't start in Docker on me@box. Is Docker or Podman running?", error: true }),
    );
  });

  it("offers to build the image, or to install the server, when it can't start in Docker", async () => {
    setRuntime("gopls", "me@box", "docker");
    await missing();
    const d = await dialog();
    expect(d).toMatchObject({
      title: "gopls can't start in Docker",
      message: "gopls's Docker image isn't built on me@box, or neither Docker nor Podman is running there. Build it, or install gopls on me@box itself?",
    });
    expect(d.kind === "confirm" && d.buttons.map((b) => [b.id, b.label, !!b.primary])).toEqual([
      ["docker", "Build Docker Image", true],
      ["install", "Install gopls", false],
      ["later", "Not now", false],
    ]);
    // gopls is on the machine already.
    vi.mocked(LSP.Which).mockResolvedValue("/home/me/go/bin/gopls");
    d.resolve("install");
    await readyAgain();
    expect(lastOpts()).not.toHaveProperty("docker");
    expect(runtimeOf("gopls", "me@box")).toBe("local");
    expect(useApp.getState().terms).toEqual([]);
  });

  it("builds the image at once when it can't start in Docker and that is picked", async () => {
    setRuntime("gopls", "me@box", "docker");
    await missing();
    (await dialog()).resolve("docker");
    await vi.waitFor(() => expect(useApp.getState().terms).toHaveLength(1));
    expect(LSP.HasImage).not.toHaveBeenCalled();
  });

  it("installs it when it isn't on the machine either", async () => {
    setRuntime("gopls", "me@box", "docker");
    await missing();
    vi.mocked(LSP.Which).mockResolvedValue("");
    (await dialog()).resolve("install");
    await vi.waitFor(() => expect(useApp.getState().terms).toHaveLength(1));
    expect(Term.Open).toHaveBeenCalledWith(expect.objectContaining({ command: spec.install!.command }));
  });

  it("offers only Docker when the plugin can't install the server", async () => {
    await missing({ install: undefined });
    const d = await dialog();
    expect(d).toMatchObject({ message: "gopls isn't installed on me@box. Run it in Docker?", detail: build });
    expect(d.kind === "confirm" && d.buttons.map((b) => [b.id, !!b.primary])).toEqual([
      ["docker", true],
      ["later", false],
    ]);
    d.resolve("later");
    await flush();
    setRuntime("gopls", "me@box", "docker");
    retry(servers()[0].key);
    expect(await dialog()).toMatchObject({ message: "gopls isn't installed on me@box. Run it in Docker?" });
  });

  it("asks only to build the image when it can't start in Docker and can't be installed", async () => {
    setRuntime("gopls", "me@box", "docker");
    await missing({ install: undefined });
    expect(await dialog()).toMatchObject({ message: "gopls's Docker image isn't built on me@box, or neither Docker nor Podman is running there. Build it?", detail: build });
  });

  it("says when it can't check for the image", async () => {
    await missing();
    vi.mocked(LSP.HasImage).mockRejectedValue(new Error("not connected"));
    (await dialog()).resolve("docker");
    await vi.waitFor(() => expect(useApp.getState().toast).toMatchObject({ text: "Cannot check for gopls: not connected", error: true }));
    expect(useApp.getState().terms).toEqual([]);
  });

  describe("switching where a ready server runs", () => {
    async function readyServer(s: Partial<ServerSpec> = {}) {
      fakeServer();
      register({ docker, ...s });
      open(main);
      await vi.waitFor(() => expect(servers()[0]?.state).toBe("ready"));
    }

    it("runs it in Docker from its entry", async () => {
      await readyServer();
      expect(servers()[0]).toMatchObject({ runtime: "local", docker: true });
      retry(servers()[0].key);
      const d = await dialog();
      expect(d).toMatchObject({ title: "Run gopls in Docker on me@box?", message: "gopls runs on me@box. Run it in Docker on me@box instead?" });
      vi.mocked(LSP.HasImage).mockResolvedValue(true);
      d.resolve("switch");
      await vi.waitFor(() => expect(servers()[0]?.runtime).toBe("docker"));
      await readyAgain();
      expect(lastOpts()).toMatchObject({ docker: { image: "matrix-lsp/gopls" } });
    });

    it("runs it on the machine again", async () => {
      setRuntime("gopls", "me@box", "docker");
      await readyServer();
      retry(servers()[0].key);
      const d = await dialog();
      expect(d).toMatchObject({ title: "Run gopls on me@box?", message: "gopls runs in Docker on me@box. Run it on me@box instead?" });
      expect(d.kind === "confirm" && d.buttons[0].label).toBe("Run on me@box");
      vi.mocked(LSP.Which).mockResolvedValue("/home/me/go/bin/gopls");
      d.resolve("switch");
      await vi.waitFor(() => expect(servers()[0]?.runtime).toBe("local"));
      await readyAgain();
      expect(lastOpts()).not.toHaveProperty("docker");
    });

    it("starts it on the machine, where its entry then says it's missing, when nothing installs it there", async () => {
      setRuntime("gopls", "me@box", "docker");
      await readyServer({ install: undefined });
      retry(servers()[0].key);
      vi.mocked(LSP.Which).mockResolvedValue("");
      (await dialog()).resolve("switch");
      await vi.waitFor(() => expect(servers()[0]?.runtime).toBe("local"));
      expect(useApp.getState().terms).toEqual([]);
    });

    it("leaves it be when cancelled, and offers nothing for a server that can't run in Docker", async () => {
      await readyServer();
      retry(servers()[0].key);
      (await dialog()).resolve("cancel");
      await flush();
      expect(runtimeOf("gopls", "me@box")).toBe("local");
      useApp.getState().dialog?.resolve(null);
      for (const d of disposers.splice(0)) d();
      await readyServer({ docker: undefined });
      retry(servers()[0].key);
      await flush();
      expect(useApp.getState().dialog).toBeNull();
    });

    it("follows a choice another window made", async () => {
      await readyServer();
      setRuntime("gopls", "me@box", "docker");
      window.dispatchEvent(new StorageEvent("storage", { key: "matrix.lsp.runtime" }));
      await vi.waitFor(() => expect(servers()[0]?.runtime).toBe("docker"));
      await readyAgain();
      // Nothing changed this time.
      const starts = vi.mocked(LSP.Start).mock.calls.length;
      window.dispatchEvent(new StorageEvent("storage", { key: "matrix.lsp.runtime" }));
      await flush();
      expect(vi.mocked(LSP.Start).mock.calls.length).toBe(starts);
    });
  });
});

describe("a server that failed", () => {
  it("starts again when its entry is clicked", async () => {
    const server = fakeServer();
    register();
    open(main);
    await vi.waitFor(() => expect(servers()[0]?.state).toBe("ready"));
    for (let i = 0; i < 4; i++) {
      await server.exit(2, "panic");
      await flush();
      await flush();
    }
    await vi.waitFor(() => expect(servers()[0]).toMatchObject({ state: "failed", error: "panic" }));
    retry(servers()[0].key);
    await vi.waitFor(() => expect(servers()[0]?.state).toBe("ready"));
    retry("unknown");
  });
});

describe("going to a definition in another file", () => {
  it("opens the file, and moves to the definition once it shows", async () => {
    vi.mocked(FS.ReadFile).mockResolvedValue(content("package util"));
    const resource = monaco.Uri.from({ scheme: "remote", path: "/repo/util.go" });
    expect(opener.openCodeEditor(null as never, resource, { startLineNumber: 3, startColumn: 6, endLineNumber: 3, endColumn: 9 })).toBe(true);
    await vi.waitFor(() => expect(useApp.getState().active).toBe("/repo/util.go"));
    expect(buffers.takeReveal("/repo/util.go")).toEqual({ startLineNumber: 3, startColumn: 6, endLineNumber: 3, endColumn: 9 });

    opener.openCodeEditor(null as never, resource, { lineNumber: 7, column: 2 });
    expect(buffers.takeReveal("/repo/util.go")).toEqual({ startLineNumber: 7, startColumn: 2, endLineNumber: 7, endColumn: 2 });
    opener.openCodeEditor(null as never, resource);
    expect(buffers.takeReveal("/repo/util.go")).toBeNull();
    expect(opener.openCodeEditor(null as never, monaco.Uri.parse("https://example.com"))).toBe(false);
  });
});
