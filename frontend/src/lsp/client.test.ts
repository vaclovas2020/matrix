// Runs against the real Monaco, whose models the client keeps in step with its server.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { LSP } from "../api";
import { monaco } from "../monaco-setup";
import { fakeServer, flush, fullCapabilities } from "../test/lsp";
import { emit } from "../test/wails-runtime";
import { LanguageClient, MAX_RESTARTS, PULL_DELAY, languageId, type ClientEvents, type ServerSpec } from "./client";
import { DOCKER_PATHS, setRuntime } from "./runtime";

vi.mock("../monaco-setup", async () => ({ monaco: await import("monaco-editor/editor/editor.api") }));

monaco.languages.register({ id: "go", extensions: [".go"] });

const spec: ServerSpec = {
  id: "gopls",
  name: "gopls",
  languages: ["go"],
  command: "gopls",
  args: ["serve"],
  paths: ["$HOME/go/bin"],
  initializationOptions: { staticcheck: true },
  settings: { gopls: { gofumpt: true, ui: { completion: { usePlaceholders: true } } } },
};
const place = { connId: "c1", root: "/home/me/proj", where: "me@box" };

function eventsSpy() {
  return {
    state: vi.fn<ClientEvents["state"]>(),
    ready: vi.fn<ClientEvents["ready"]>(),
    diagnostics: vi.fn<ClientEvents["diagnostics"]>(),
    cleared: vi.fn<ClientEvents["cleared"]>(),
    message: vi.fn<ClientEvents["message"]>(),
  } satisfies ClientEvents;
}

const models: monaco.editor.ITextModel[] = [];
const model = (path: string, text: string) => {
  const m = monaco.editor.createModel(text, undefined, monaco.Uri.from({ scheme: "remote", path }));
  models.push(m);
  return m;
};

afterEach(() => {
  for (const m of models.splice(0)) m.dispose();
});

async function ready(s: Partial<ServerSpec> = {}, handlers = {}) {
  const server = fakeServer(handlers);
  const events = eventsSpy();
  const client = new LanguageClient({ ...spec, ...s }, place, events);
  await client.start();
  return { server, events, client };
}

describe("starting", () => {
  it("starts the server where the workspace is and runs the handshake", async () => {
    const { server, events, client } = await ready();
    expect(server.started).toEqual([{ id: server.last(), connId: "c1", root: "/home/me/proj", command: "gopls", args: ["serve"], paths: ["$HOME/go/bin"] }]);
    const [init] = server.calls("initialize");
    expect(init.params).toMatchObject({
      processId: null,
      rootUri: "file:///home/me/proj",
      rootPath: "/home/me/proj",
      workspaceFolders: [{ uri: "file:///home/me/proj", name: "proj" }],
      initializationOptions: { staticcheck: true },
    });
    expect(init.params.capabilities.textDocument.definition).toEqual({ linkSupport: true });
    expect(server.calls("initialized")).toHaveLength(1);
    expect(server.calls("workspace/didChangeConfiguration")[0].params).toEqual({ settings: spec.settings });
    expect(client.state).toBe("ready");
    expect(client.capabilities).toEqual(fullCapabilities);
    expect(events.ready).toHaveBeenCalledWith(client);
    expect(events.state).toHaveBeenCalledTimes(2); // starting, ready
    await client.start(); // already running
    expect(server.started).toHaveLength(1);
  });

  it("starts in Docker when Docker was picked for the server on its machine", async () => {
    const docker = { image: "matrix-lsp/gopls", dockerfile: "FROM golang", volumes: ["mod:/go/pkg/mod"], env: { A: "1" } };
    setRuntime("gopls", "me@box", "docker");
    const { server, client } = await ready({ docker });
    expect(client.runtime).toBe("docker");
    expect(server.started[0]).toEqual({
      id: server.last(),
      connId: "c1",
      root: "/home/me/proj",
      command: "gopls",
      args: ["serve"],
      paths: DOCKER_PATHS,
      docker: { image: "matrix-lsp/gopls", volumes: ["mod:/go/pkg/mod"], env: { A: "1" } },
    });
    await client.stop();

    // The container's own command, and nothing more.
    const other = await ready({ args: undefined, docker: { image: "img", dockerfile: "FROM x", command: "srv", args: ["--stdio"] } });
    expect(other.server.started[0]).toMatchObject({ command: "srv", args: ["--stdio"], docker: { image: "img", volumes: [], env: {} } });
    await other.client.stop();
    const bare = await ready({ args: undefined, docker: { image: "img", dockerfile: "FROM x" } });
    expect(bare.server.started[0]).toMatchObject({ command: "gopls", args: [] });
  });

  it("starts on the machine when Docker wasn't picked, or the server can't run in it", async () => {
    const docker = { image: "matrix-lsp/gopls", dockerfile: "FROM golang" };
    const { server, client } = await ready({ docker });
    expect(client.runtime).toBe("local");
    expect(server.started[0]).not.toHaveProperty("docker");
    await client.stop();
    setRuntime("gopls", "me@box", "docker");
    const plain = await ready();
    expect(plain.client.runtime).toBe("local");
    expect(plain.server.started[0]).not.toHaveProperty("docker");
  });

  it("starts with what is left out, and without settings", async () => {
    const server = fakeServer({ initialize: () => null });
    const client = new LanguageClient({ id: "x", name: "x", languages: ["go"], command: "x" }, { connId: "local", root: "/", where: "this Mac" }, eventsSpy());
    await client.start();
    expect(server.started[0]).toMatchObject({ args: [], paths: [] });
    expect(server.calls("initialize")[0].params).toMatchObject({ initializationOptions: null, workspaceFolders: [{ name: "/" }] });
    expect(server.calls("workspace/didChangeConfiguration")).toHaveLength(0);
    expect(client.capabilities).toEqual({});
  });

  it("fails when the server can't start or answer", async () => {
    fakeServer();
    vi.mocked(LSP.Start).mockRejectedValueOnce(new Error("not connected"));
    const client = new LanguageClient(spec, place, eventsSpy());
    await client.start();
    expect(client.state).toBe("failed");
    expect(client.error).toBe("not connected");

    // Sending fails, as when the process is ending: its exit says why.
    const { server, client: other } = await ready({}, { initialize: () => Promise.reject(new Error("language server x is not running")) });
    expect(other.state).toBe("starting");
    expect(LSP.Stop).toHaveBeenCalledWith(server.last());
    await server.exit(127);
    expect(other.state).toBe("missing");
  });

  it("fails when the handshake gets an error", async () => {
    const server = fakeServer();
    vi.mocked(LSP.Send).mockImplementation((async (proc: string, text: string) => {
      const msg = JSON.parse(text);
      if (msg.method === "initialize")
        setTimeout(() => void emitMessage(proc, { id: msg.id, error: { code: 1, message: "bad init" } }));
    }) as unknown as typeof LSP.Send);
    const client = new LanguageClient(spec, place, eventsSpy());
    await client.start();
    expect(LSP.Stop).toHaveBeenCalledWith(server.last());
    // Ended, it fails with the error, without starting again.
    await server.exit(0);
    expect(client.state).toBe("failed");
    expect(client.error).toBe("bad init");
    expect(server.started).toHaveLength(1);
  });

  it("stops a server that started after it was stopped", async () => {
    const server = fakeServer();
    let started!: () => void;
    vi.mocked(LSP.Start).mockImplementation(((opts: (typeof server.started)[number]) => {
      server.started.push(opts);
      return new Promise<void>((r) => (started = r));
    }) as unknown as typeof LSP.Start);
    const client = new LanguageClient(spec, place, eventsSpy());
    const starting = client.start();
    await flush();
    await client.stop();
    started();
    await starting;
    expect(LSP.Stop).toHaveBeenCalledWith(server.last());
    expect(server.calls("initialize")).toHaveLength(0);
    expect(client.state).toBe("stopped");
  });
});

describe("documents", () => {
  it("sends opens, edits, saves and closes", async () => {
    const { server, client } = await ready();
    const m = model("/home/me/proj/main.go", "package main\n");
    expect(client.has(m)).toBe(false);
    client.open(m);
    client.open(m); // once
    expect(client.has(m)).toBe(true);
    m.applyEdits([{ range: new monaco.Range(1, 9, 1, 13), text: "foo" }]);
    const sub = m.onDidChangeContent((e) => client.change(m, e));
    m.applyEdits([{ range: new monaco.Range(2, 1, 2, 1), text: "x" }]);
    sub.dispose();
    client.save(m);
    client.close(m);
    client.close(m); // once
    await flush();
    const uri = "file:///home/me/proj/main.go";
    expect(server.calls("textDocument/didOpen")).toEqual([
      expect.objectContaining({ params: { textDocument: { uri, languageId: "go", version: 1, text: "package main\n" } } }),
    ]);
    expect(server.calls("textDocument/didChange")[0].params).toEqual({
      textDocument: { uri, version: m.getVersionId() },
      contentChanges: [{ range: { start: { line: 1, character: 0 }, end: { line: 1, character: 0 } }, rangeLength: 0, text: "x" }],
    });
    expect(server.calls("textDocument/didSave")[0].params).toEqual({ textDocument: { uri } });
    expect(server.calls("textDocument/didClose")).toHaveLength(1);
    expect(client.has(m)).toBe(false);
  });

  it("opens files with the language ids the server knows them by", async () => {
    const languageIds = { ".tsx": "typescriptreact" };
    const { server, client } = await ready({ languageIds });
    const tsx = model("/home/me/proj/App.TSX", "x");
    client.open(tsx);
    client.open(model("/home/me/proj/main.go", "package main\n"));
    await flush();
    expect(server.calls("textDocument/didOpen").map((m) => m.params.textDocument.languageId)).toEqual(["typescriptreact", "go"]);
    // Monaco's id for files with no extension, or one the spec doesn't name.
    expect(languageId({ ...spec, languageIds }, model("/home/me/proj/.tsx", ""))).toBe("plaintext");
    expect(languageId({ ...spec, languageIds }, model("/home/me/proj/Makefile", ""))).toBe("plaintext");
    expect(languageId({ ...spec, languageIds: { ".go": "" } }, model("/home/me/proj/x.go", ""))).toBe("go");
    expect(languageId({ ...spec, languageIds }, model("/home/me/proj/x.constructor", ""))).toBe("plaintext");
    expect(languageId(spec, tsx)).toBe("plaintext");
  });

  it("sends the whole text to servers that want that, with saves", async () => {
    const { server, client } = await ready({}, { initialize: () => ({ capabilities: { textDocumentSync: 1 } }) });
    const m = model("/a.go", "a");
    client.open(m);
    const sub = m.onDidChangeContent((e) => client.change(m, e));
    m.applyEdits([{ range: new monaco.Range(1, 2, 1, 2), text: "b" }]);
    sub.dispose();
    client.save(m);
    await flush();
    expect(server.calls("textDocument/didChange")[0].params.contentChanges).toEqual([{ text: "ab" }]);
    expect(server.calls("textDocument/didSave")[0].params).toEqual({ textDocument: { uri: "file:///a.go" } });
  });

  it("includes the text in saves when asked", async () => {
    const { server, client } = await ready({}, { initialize: () => ({ capabilities: { textDocumentSync: { openClose: true, change: 0, save: { includeText: true } } } }) });
    const m = model("/a.go", "a");
    client.open(m);
    const sub = m.onDidChangeContent((e) => client.change(m, e));
    m.applyEdits([{ range: new monaco.Range(1, 2, 1, 2), text: "b" }]);
    sub.dispose();
    client.save(m);
    await flush();
    expect(server.calls("textDocument/didChange")).toHaveLength(0);
    expect(server.calls("textDocument/didSave")[0].params).toEqual({ textDocument: { uri: "file:///a.go" }, text: "ab" });
  });

  it("sends nothing to servers that don't follow documents", async () => {
    const { server, client } = await ready({}, { initialize: () => ({ capabilities: { textDocumentSync: { change: 2 } } }) });
    const m = model("/a.go", "a");
    client.open(m);
    client.save(m);
    expect(client.has(m)).toBe(false);
    const other = await ready({}, { initialize: () => ({ capabilities: { textDocumentSync: { openClose: true } } }) });
    const n = model("/b.go", "b");
    other.client.open(n);
    other.client.save(n);
    await flush();
    expect(server.calls("textDocument/didOpen")).toHaveLength(0);
    expect(other.server.calls("textDocument/didOpen")).toHaveLength(1);
    expect(other.server.calls("textDocument/didSave")).toHaveLength(0);
  });

  it("leaves out documents it hasn't opened", async () => {
    const { server, client } = await ready();
    const m = model("/a.go", "a");
    client.change(m, { changes: [] } as never);
    client.save(m);
    await flush();
    expect(server.sent.filter((s) => s.method?.startsWith("textDocument/"))).toEqual([]);
  });

  it("sends messages in order, one after another", async () => {
    const { server, client } = await ready();
    let release!: () => void;
    const order: string[] = [];
    vi.mocked(LSP.Send).mockImplementation((async (_proc: string, text: string) => {
      const { method } = JSON.parse(text);
      if (method === "textDocument/didOpen") await new Promise<void>((r) => (release = r));
      order.push(method);
    }) as unknown as typeof LSP.Send);
    const m = model("/a.go", "a");
    client.open(m);
    client.close(m);
    await flush();
    expect(order).toEqual([]);
    release();
    await flush();
    expect(order).toEqual(["textDocument/didOpen", "textDocument/didClose"]);
    void server;
  });
});

describe("diagnostics a server waits to be asked for", () => {
  const diag = (message: string) => ({ range: { start: { line: 0, character: 0 }, end: { line: 0, character: 1 } }, severity: 1, message });
  const caps = (diagnosticProvider: unknown) => ({ initialize: () => ({ capabilities: { ...fullCapabilities, diagnosticProvider } }) });
  const a = "file:///home/me/proj/a.go";
  const b = "file:///home/me/proj/b.go";
  /** Answers the client's request `id` with an error, as a server does. */
  const fail = (proc: string, id: unknown, code: number) => emit("lsp:message", { id: proc, message: JSON.stringify({ jsonrpc: "2.0", id, error: { code, message: "no" } }) });

  it("asks for each open file's, and for every file's again after an edit when they depend on each other", async () => {
    let n = 0;
    const { server, events, client } = await ready({}, {
      ...caps({ identifier: "ts", interFileDependencies: true }),
      "textDocument/diagnostic": (p: { textDocument: { uri: string } }) =>
        ++n <= 2 ? { kind: "full", resultId: `r${n}`, items: [diag(p.textDocument.uri)] } : { kind: "unchanged", resultId: `u${n}` },
    });
    const ma = model("/home/me/proj/a.go", "package a\n");
    client.open(ma);
    client.open(model("/home/me/proj/b.go", "package b\n"));
    await vi.waitFor(() => expect(events.diagnostics).toHaveBeenCalledTimes(2));
    expect(events.diagnostics).toHaveBeenCalledWith(client, a, [diag(a)]);
    expect(events.diagnostics).toHaveBeenCalledWith(client, b, [diag(b)]);
    expect(server.calls("textDocument/diagnostic").map((m) => m.params)).toEqual([
      { textDocument: { uri: a }, identifier: "ts" },
      { textDocument: { uri: b }, identifier: "ts" },
    ]);

    // Edits in a row are asked about once they pause.
    const sub = ma.onDidChangeContent((e) => client.change(ma, e));
    ma.applyEdits([{ range: new monaco.Range(1, 1, 1, 1), text: "x" }]);
    ma.applyEdits([{ range: new monaco.Range(1, 1, 1, 1), text: "y" }]);
    sub.dispose();
    await vi.waitFor(() => expect(server.calls("textDocument/diagnostic")).toHaveLength(4));
    expect(server.calls("textDocument/diagnostic").slice(2).map((m) => m.params.previousResultId).sort()).toEqual(["r1", "r2"]);
    await flush();
    // Unchanged: what was reported still holds.
    expect(events.diagnostics).toHaveBeenCalledTimes(2);

    // The server asks the client to ask again.
    expect((await server.ask("workspace/diagnostic/refresh", null, "refresh"))?.result).toBeNull();
    expect(server.calls("textDocument/diagnostic")).toHaveLength(6);

    client.close(ma);
    expect(events.diagnostics).toHaveBeenLastCalledWith(client, a, []);
  });

  it("asks only about the edited file when files don't depend on each other", async () => {
    const { server, client } = await ready({}, { ...caps({ interFileDependencies: false }), "textDocument/diagnostic": () => ({ kind: "full", items: [] }) });
    const ma = model("/home/me/proj/a.go", "package a\n");
    const mb = model("/home/me/proj/b.go", "package b\n");
    client.open(ma);
    client.open(mb);
    const sub = mb.onDidChangeContent((e) => client.change(mb, e));
    mb.applyEdits([{ range: new monaco.Range(1, 1, 1, 1), text: "x" }]);
    sub.dispose();
    await vi.waitFor(() => expect(server.calls("textDocument/diagnostic")).toHaveLength(3));
    expect(server.calls("textDocument/diagnostic")[2].params).toEqual({ textDocument: { uri: b } });
    // Closing a file asked about only once still clears what it reported.
    client.close(model("/home/me/proj/c.go", ""));
  });

  it("asks again when the server cancels, keeps only the latest answer, and logs failures", async () => {
    const debug = vi.spyOn(console, "debug").mockImplementation(() => {});
    const later: ((r: unknown) => void)[] = [];
    const { server, events, client } = await ready({}, {
      ...caps({ interFileDependencies: false }),
      "textDocument/diagnostic": () => new Promise((resolve) => later.push(resolve)),
    });
    const ma = model("/home/me/proj/a.go", "package a\n");
    client.open(ma);
    await flush();
    const first = server.calls("textDocument/diagnostic")[0];
    await fail(first.proc, first.id, -32802);
    await vi.waitFor(() => expect(server.calls("textDocument/diagnostic")).toHaveLength(2));

    // A second edit asks again before the first answer comes: only the second counts.
    const sub = ma.onDidChangeContent((e) => client.change(ma, e));
    ma.applyEdits([{ range: new monaco.Range(1, 1, 1, 1), text: "x" }]);
    await vi.waitFor(() => expect(server.calls("textDocument/diagnostic")).toHaveLength(3));
    later[2]({ kind: "full", items: [diag("new")] });
    later[1]({ kind: "full", items: [diag("old")] });
    await vi.waitFor(() => expect(events.diagnostics).toHaveBeenCalled());
    await flush();
    expect(events.diagnostics.mock.calls).toEqual([[client, a, [diag("new")]]]);

    ma.applyEdits([{ range: new monaco.Range(1, 1, 1, 1), text: "y" }]);
    sub.dispose();
    await vi.waitFor(() => expect(server.calls("textDocument/diagnostic")).toHaveLength(4));
    const fourth = server.calls("textDocument/diagnostic")[3];
    await fail(fourth.proc, fourth.id, -32603);
    expect(debug).toHaveBeenCalledWith(expect.stringContaining("no diagnostics for"), expect.anything());
    expect(server.calls("textDocument/diagnostic")).toHaveLength(4);
  });

  it("asks nothing of servers that send them, or once stopped", async () => {
    const { server, client } = await ready({}, caps(true));
    const ma = model("/home/me/proj/a.go", "package a\n");
    client.open(ma);
    const sub = ma.onDidChangeContent((e) => client.change(ma, e));
    ma.applyEdits([{ range: new monaco.Range(1, 1, 1, 1), text: "x" }]);
    sub.dispose();
    await new Promise((r) => setTimeout(r, PULL_DELAY + 50));
    expect(server.calls("textDocument/diagnostic")).toHaveLength(0);
    expect((await server.ask("workspace/diagnostic/refresh", null, "refresh"))?.result).toBeNull();
    expect(server.calls("textDocument/diagnostic")).toHaveLength(0);
  });

  it("keeps those the server sends apart from those it answers with", async () => {
    // As rust-analyzer does: it sends what cargo finds, then asks to be asked for its own.
    vi.spyOn(console, "debug").mockImplementation(() => {});
    const file = "/home/me/proj/a+b.go";
    const uri = monaco.Uri.file(file).toString();
    const theirs = "file:///home/me/proj/a+b.go";
    expect(uri).not.toBe(theirs);
    let own = [diag("own")];
    const { server, events, client } = await ready({}, { ...caps({ interFileDependencies: true }), "textDocument/diagnostic": () => ({ kind: "full", items: own }) });
    const messages = () => {
      expect(events.diagnostics).toHaveBeenLastCalledWith(client, uri, expect.anything());
      return events.diagnostics.mock.lastCall![2].map((d) => d.message);
    };
    const m = model(file, "package a\n");
    client.open(m);
    await vi.waitFor(() => expect(messages()).toEqual(["own"]));

    await server.notify("textDocument/publishDiagnostics", { uri: theirs, diagnostics: [diag("cargo")] });
    expect(messages()).toEqual(["own", "cargo"]);
    own = [diag("newer")];
    await server.ask("workspace/diagnostic/refresh", null, "refresh");
    await vi.waitFor(() => expect(messages()).toEqual(["newer", "cargo"]));

    await server.notify("textDocument/publishDiagnostics", { uri: theirs, diagnostics: [] });
    expect(messages()).toEqual(["newer"]);

    // Closing a file only takes away what the server was asked for.
    await server.notify("textDocument/publishDiagnostics", { uri: theirs, diagnostics: [diag("cargo")] });
    client.close(m);
    expect(messages()).toEqual(["cargo"]);

    // A server that starts again starts with neither.
    await server.exit(1);
    await vi.waitFor(() => expect(client.state).toBe("ready"));
    client.open(m);
    await vi.waitFor(() => expect(messages()).toEqual(["newer"]));
  });

  it("drops an answer that comes after the server stopped", async () => {
    let answer: (r: unknown) => void = () => {};
    const { server, events, client } = await ready({}, { ...caps({}), "textDocument/diagnostic": () => new Promise((r) => (answer = r)) });
    client.open(model("/home/me/proj/a.go", "package a\n"));
    await vi.waitFor(() => expect(server.calls("textDocument/diagnostic")).toHaveLength(1));
    const stopped = client.stop();
    answer({ kind: "full", items: [diag("late")] });
    await server.exit(0);
    await stopped;
    await flush();
    expect(events.diagnostics).not.toHaveBeenCalled();
  });
});

describe("the server's requests and notifications", () => {
  it("answers configuration from the plugin's settings", async () => {
    const { server } = await ready();
    const answer = await server.ask("workspace/configuration", { items: [{ section: "gopls" }, { section: "gopls.ui.completion" }, { section: "nope.x" }, {}] });
    expect(answer?.result).toEqual([spec.settings!.gopls, { usePlaceholders: true }, null, spec.settings]);
    const none = await (await ready({ settings: undefined })).server.ask("workspace/configuration", { items: [{ section: "a" }, {}] });
    expect(none?.result).toEqual([null, null]);
  });

  it("accepts registrations and progress, and names the workspace folder", async () => {
    const { server } = await ready();
    for (const method of ["client/registerCapability", "client/unregisterCapability", "window/workDoneProgress/create"])
      expect((await server.ask(method, {}, method))?.result).toBeNull();
    expect((await server.ask("workspace/workspaceFolders", null, "wf"))?.result).toEqual([{ uri: "file:///home/me/proj", name: "proj" }]);
  });

  it("passes on diagnostics and messages", async () => {
    const { server, events, client } = await ready();
    const info = vi.spyOn(console, "info").mockImplementation(() => {});
    const debug = vi.spyOn(console, "debug").mockImplementation(() => {});
    await server.notify("textDocument/publishDiagnostics", { uri: "file:///a.go", diagnostics: [{ message: "x" }] });
    await server.notify("textDocument/publishDiagnostics", { uri: "file:///b.go" });
    await server.notify("window/showMessage", { type: 1, message: "broken" });
    await server.notify("window/showMessage", { type: 2, message: "careful" });
    await server.notify("window/showMessage", { type: 3, message: "fyi" });
    await server.notify("window/logMessage", { type: 4, message: "log" });
    const answer = await server.ask("window/showMessageRequest", { type: 1, message: "pick", actions: [] });
    expect(events.diagnostics).toHaveBeenCalledWith(client, "file:///a.go", [{ message: "x" }]);
    expect(events.diagnostics).toHaveBeenCalledWith(client, "file:///b.go", []);
    expect(events.message.mock.calls).toEqual([
      [client, "broken", true],
      [client, "careful", false],
      [client, "pick", true],
    ]);
    expect(info).toHaveBeenCalledWith("gopls: fyi");
    expect(debug).toHaveBeenCalledWith("gopls: log");
    expect(answer?.result).toBeNull();
  });

  it("ignores messages of another process", async () => {
    const { server, events } = await ready();
    await server.notify("textDocument/publishDiagnostics", { uri: "file:///a.go", diagnostics: [] }, "other");
    expect(events.diagnostics).not.toHaveBeenCalled();
  });
});

describe("requests", () => {
  it("asks the server, and answers null when it isn't running", async () => {
    const { client } = await ready({}, { "textDocument/hover": () => ({ contents: "hi" }) });
    await expect(client.request("textDocument/hover", {})).resolves.toEqual({ contents: "hi" });
    await client.stop();
    await expect(client.request("textDocument/hover", {})).resolves.toBeNull();
  });
});

describe("ending", () => {
  it("shuts down, then stops the process", async () => {
    const { server, events, client } = await ready();
    await client.stop();
    expect(server.calls("shutdown")).toHaveLength(1);
    expect(server.calls("exit")).toHaveLength(1);
    expect(LSP.Stop).toHaveBeenCalledWith(server.last());
    expect(client.state).toBe("stopped");
    expect(events.cleared).toHaveBeenCalled();
    // Its exit afterwards is expected.
    await server.exit(0);
    expect(server.started).toHaveLength(1);
  });

  it("doesn't wait long for a server that doesn't answer shutdown", async () => {
    const { server, client } = await ready({}, { shutdown: () => new Promise(() => {}) });
    vi.useFakeTimers();
    try {
      const stopping = client.stop();
      await vi.advanceTimersByTimeAsync(1000);
      await stopping;
    } finally {
      vi.useRealTimers();
    }
    // Go then closes its input, and kills it if it doesn't quit.
    expect(LSP.Stop).toHaveBeenCalledWith(server.last());
  });

  it("starts a crashed server again, a few times", async () => {
    const { server, events, client } = await ready();
    for (let i = 1; i <= MAX_RESTARTS; i++) {
      await server.exit(2, `panic ${i}`);
      expect(client.error).toBe(`panic ${i}`);
      await vi.waitFor(() => expect(client.state).toBe("ready"));
      expect(server.started).toHaveLength(i + 1);
    }
    await server.exit(2, "");
    expect(client.state).toBe("failed");
    expect(client.error).toBe("exit status 2");
    expect(events.cleared).toHaveBeenCalledTimes(MAX_RESTARTS + 1);
    // Clicking it in the status bar starts it again.
    client.restart();
    await vi.waitFor(() => expect(client.state).toBe("ready"));
    expect(client.restarts).toBe(0);
  });

  it("says why a server failed when it gives no reason", async () => {
    const { server, client } = await ready();
    client.restarts = MAX_RESTARTS;
    await emitExit(server.last(), 1, "", "");
    expect(client.error).toBe("It exited with status 1.");
  });

  it("knows a server that isn't installed", async () => {
    const server = fakeServer({ initialize: () => new Promise(() => {}) });
    const client = new LanguageClient(spec, place, eventsSpy());
    void client.start();
    await flush();
    await server.exit(127, "gopls: command not found");
    expect(client.state).toBe("missing");
    expect(server.started).toHaveLength(1);
  });

  it("counts a crash with 127 once running as a crash", async () => {
    const { server, client } = await ready();
    await server.exit(127);
    await vi.waitFor(() => expect(client.state).toBe("ready"));
    expect(server.started).toHaveLength(2);
  });
});

const emitExit = (id: string, code: number, stderr: string, error: string) => emit("lsp:exit", { id, code, stderr, error });
const emitMessage = (id: string, msg: object) => emit("lsp:message", { id, message: JSON.stringify(msg) });

beforeEach(() => {
  vi.mocked(LSP.Stop).mockResolvedValue(undefined);
});
