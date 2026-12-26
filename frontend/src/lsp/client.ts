// One language server for one workspace: starts it where the workspace is, runs the
// protocol's handshake, keeps the server in step with the open files, and starts it again
// if it crashes.
import { Events } from "@wailsio/runtime";
import type * as lsp from "vscode-languageserver-protocol";
import { AppEvents, LSP, errMsg, uid, type LspExitEvent } from "../api";
import type { monaco } from "../monaco-setup";
import { fileUri, toRange, uriPath } from "./convert";
import { Connection, ErrorCodes, ResponseError, type CancellationToken } from "./jsonrpc";
import { DOCKER_PATHS, runtimeOf, type DockerSpec, type Runtime } from "./runtime";

/** A language server, as a plugin registers it (see docs/plugins.md). */
export interface ServerSpec {
  id: string;
  /** Shown in the status bar and in messages, e.g. "gopls". */
  name: string;
  /** Monaco's ids of the languages it serves, e.g. ["go"]. */
  languages: string[];
  /**
   * The language ids the server knows files by, where they differ from Monaco's, by file
   * extension, e.g. { ".tsx": "typescriptreact" }: Monaco calls a .tsx file "typescript".
   */
  languageIds?: Record<string, string>;
  command: string;
  args?: string[];
  /** Folders put in front of PATH, e.g. "$HOME/go/bin". */
  paths?: string[];
  initializationOptions?: unknown;
  /** What workspace/configuration answers, by section, e.g. { gopls: { … } }. */
  settings?: Record<string, unknown>;
  /** How to install it, offered when it isn't found. */
  install?: { command: string; label?: string };
  /** How to run it in Docker, which Matrix offers too when it isn't found. */
  docker?: DockerSpec;
}

/** Where a server runs: the workspace's connection and folder, and a label for messages. */
export interface Place {
  connId: string;
  root: string;
  where: string;
}

/**
 * starting: being started; ready: running; failed: crashed too often or couldn't start;
 * missing: its command isn't installed; stopped: stopped for good.
 */
export type ServerState = "starting" | "ready" | "failed" | "missing" | "stopped";

/** What a client tells the one that runs it. */
export interface ClientEvents {
  state(client: LanguageClient): void;
  ready(client: LanguageClient): void;
  diagnostics(client: LanguageClient, uri: string, diagnostics: lsp.Diagnostic[]): void;
  /** The server stopped: its diagnostics no longer hold. */
  cleared(client: LanguageClient): void;
  message(client: LanguageClient, text: string, error: boolean): void;
}

/** How often a server that crashes is started again before it counts as failed. */
export const MAX_RESTARTS = 3;

/** How long a server has to answer shutdown before it is stopped anyway. */
export const SHUTDOWN_TIMEOUT = 1000;

/** How long after the last edit the diagnostics are asked for, from a server that waits to be asked. */
export const PULL_DELAY = 300;

/** The status a shell gives a command it can't find. */
const NOT_FOUND = 127;

/** The clients by the id of the server process they run, to route its events. */
const routes = new Map<string, LanguageClient>();

Events.On(AppEvents.LspMessage, (ev) => routes.get(ev.data.id)?.receive(ev.data.id, ev.data.message));
Events.On(AppEvents.LspExit, (ev) => routes.get(ev.data.id)?.exited(ev.data));

/** The capabilities this client has; servers only offer what is asked for here. */
const clientCapabilities: lsp.ClientCapabilities = {
  general: { positionEncodings: ["utf-16"] },
  textDocument: {
    synchronization: { didSave: true, dynamicRegistration: false },
    completion: {
      contextSupport: true,
      completionItem: {
        snippetSupport: true,
        documentationFormat: ["markdown", "plaintext"],
        insertReplaceSupport: true,
        labelDetailsSupport: true,
        deprecatedSupport: true,
        preselectSupport: true,
        tagSupport: { valueSet: [1] },
        resolveSupport: { properties: ["documentation", "detail", "additionalTextEdits"] },
      },
      completionItemKind: { valueSet: Array.from({ length: 25 }, (_, i) => (i + 1) as lsp.CompletionItemKind) },
      completionList: { itemDefaults: ["commitCharacters", "editRange", "insertTextFormat"] },
    },
    hover: { contentFormat: ["markdown", "plaintext"] },
    signatureHelp: {
      contextSupport: true,
      signatureInformation: {
        documentationFormat: ["markdown", "plaintext"],
        parameterInformation: { labelOffsetSupport: true },
        activeParameterSupport: true,
      },
    },
    definition: { linkSupport: true },
    documentSymbol: {
      hierarchicalDocumentSymbolSupport: true,
      symbolKind: { valueSet: Array.from({ length: 26 }, (_, i) => (i + 1) as lsp.SymbolKind) },
      tagSupport: { valueSet: [1] },
    },
    formatting: {},
    publishDiagnostics: { tagSupport: { valueSet: [1, 2] }, codeDescriptionSupport: true },
    diagnostic: { dynamicRegistration: false, relatedDocumentSupport: false },
  },
  workspace: { configuration: true, workspaceFolders: true, diagnostics: { refreshSupport: true } },
  window: { showMessage: {} },
};

/** Looks up a dotted section, e.g. "gopls" or "go.vet", in a plugin's settings. */
function section(settings: Record<string, unknown> | undefined, name: string | undefined): unknown {
  if (!name) return settings ?? null;
  let v: unknown = settings;
  for (const part of name.split(".")) {
    if (!v || typeof v !== "object") return null;
    v = (v as Record<string, unknown>)[part];
  }
  return v ?? null;
}

/** The language id the server knows a file by: the spec's for its extension, else Monaco's. */
export function languageId(spec: ServerSpec, model: monaco.editor.ITextModel): string {
  const name = model.uri.path.split("/").pop() ?? "";
  const dot = name.lastIndexOf(".");
  const ext = dot > 0 ? name.slice(dot).toLowerCase() : "";
  return (ext && spec.languageIds && Object.prototype.hasOwnProperty.call(spec.languageIds, ext) && spec.languageIds[ext]) || model.getLanguageId();
}

/** Resolves to undefined if `p` takes longer than ms. */
const within = <T>(p: Promise<T>, ms: number) =>
  Promise.race([p, new Promise<undefined>((resolve) => setTimeout(() => resolve(undefined), ms))]);

export class LanguageClient {
  /** Unique to this client: the owner of its markers in Monaco. */
  readonly key = `lsp:${uid()}`;
  state: ServerState = "stopped";
  /** Why it failed, for the status bar's tooltip. */
  error = "";
  capabilities: lsp.ServerCapabilities | null = null;
  /** How often it was started again after a crash. */
  restarts = 0;
  /** Where it runs, as chosen for its server and machine when it last started. */
  runtime: Runtime = "local";

  private conn: Connection | null = null;
  /** The id of the server process running now. */
  private proc: string | null = null;
  /** Messages go out one after another: calls to Go can overtake each other. */
  private outbox: Promise<unknown> = Promise.resolve();
  /** The documents open on the server, by their LSP address. */
  private docs = new Map<string, monaco.editor.ITextModel>();
  private stopping = false;
  /** Why the handshake failed, until the server's exit is known. */
  private handshakeError = "";
  /**
   * For a server that is asked for diagnostics rather than sending them: the last answer's id
   * of each document, and how often it was asked, so only the latest answer counts.
   */
  private pulls = new Map<string, { resultId?: string; asked: number }>();
  /**
   * The diagnostics the server sent, and those it was asked for, by address. A server can do
   * both, as rust-analyzer does: it sends what cargo finds, and answers with its own.
   */
  private sent = new Map<string, lsp.Diagnostic[]>();
  private answered = new Map<string, lsp.Diagnostic[]>();
  /** The documents whose diagnostics are to be asked for once the edits pause. */
  private due = new Set<string>();
  private pullTimer: ReturnType<typeof setTimeout> | undefined;

  constructor(
    readonly spec: ServerSpec,
    readonly place: Place,
    private events: ClientEvents,
  ) {}

  /** Starts the server, and runs the handshake. */
  async start() {
    if (this.proc) return;
    this.stopping = false;
    this.setState("starting");
    const id = uid();
    const conn = new Connection((text) => {
      const sent = this.outbox.then(() => LSP.Send(id, text));
      this.outbox = sent.catch(() => {});
      return sent;
    });
    this.conn = conn;
    this.proc = id;
    routes.set(id, this);
    this.handle(conn);
    const { connId, root, where } = this.place;
    this.handshakeError = "";
    this.runtime = this.spec.docker ? runtimeOf(this.spec.id, where) : "local";
    const docker = this.runtime === "docker" ? this.spec.docker : undefined;
    try {
      await LSP.Start(
        docker
          ? {
              id,
              connId,
              root,
              command: docker.command ?? this.spec.command,
              args: docker.args ?? this.spec.args ?? [],
              paths: DOCKER_PATHS,
              docker: { image: docker.image, volumes: docker.volumes ?? [], env: docker.env ?? {} },
            }
          : { id, connId, root, command: this.spec.command, args: this.spec.args ?? [], paths: this.spec.paths ?? [] },
      );
    } catch (e) {
      // It never ran, so no exit will say why.
      if (this.proc !== id) return;
      this.error = errMsg(e);
      this.drop();
      this.setState("failed");
      return;
    }
    if (this.proc !== id) {
      // Stopped while it was starting.
      void LSP.Stop(id).catch(() => {});
      return;
    }
    try {
      const uri = fileUri(root);
      const result = await conn.request<lsp.InitializeResult>("initialize", {
        processId: null,
        clientInfo: { name: "Matrix" },
        rootUri: uri,
        rootPath: root,
        workspaceFolders: [{ uri, name: root.split("/").pop() || root }],
        initializationOptions: this.spec.initializationOptions ?? null,
        capabilities: clientCapabilities,
      } satisfies lsp.InitializeParams);
      if (this.proc !== id) return;
      this.capabilities = result?.capabilities ?? {};
      this.error = "";
      await conn.notify("initialized", {});
      if (this.spec.settings) await conn.notify("workspace/didChangeConfiguration", { settings: this.spec.settings });
      this.setState("ready");
      this.events.ready(this);
    } catch (e) {
      if (this.proc !== id) return; // it exited, which says why
      // The server may be ending already, as one that isn't installed does: its exit says
      // which it is. Otherwise it is ended, and fails with this error.
      this.handshakeError = errMsg(e);
      void LSP.Stop(id).catch(() => {});
    }
  }

  /** Stops the server: asks it to shut down, then ends it. */
  async stop() {
    this.stopping = true;
    const { conn, proc } = this;
    if (proc && conn && this.state === "ready") {
      const quit = async () => {
        await conn.request("shutdown").catch(() => {});
        await conn.notify("exit");
      };
      await within(quit(), SHUTDOWN_TIMEOUT);
    }
    if (proc) void LSP.Stop(proc).catch(() => {});
    this.drop();
    this.setState("stopped");
  }

  /** Starts it again after it failed or was installed. */
  restart() {
    this.restarts = 0;
    void this.start();
  }

  /** Marks the server as not installed. */
  missing() {
    this.setState("missing");
  }

  /** Whether the server has the document open, so it can answer about it. */
  has(model: monaco.editor.ITextModel) {
    return this.state === "ready" && this.docs.has(fileUri(model.uri.path));
  }

  /** Asks the server; null when it isn't running. */
  request<R>(method: string, params: unknown, token?: CancellationToken): Promise<R | null> {
    if (this.state !== "ready" || !this.conn) return Promise.resolve(null);
    return this.conn.request<R>(method, params, token);
  }

  // ---------- documents ----------

  /** How the server wants changes: 0 not at all, 1 whole text, 2 the edits. */
  private get syncKind(): number {
    const sync = this.capabilities?.textDocumentSync;
    return typeof sync === "number" ? sync : (sync?.change ?? 0);
  }

  private get openClose(): boolean {
    const sync = this.capabilities?.textDocumentSync;
    return typeof sync === "number" ? sync > 0 : !!sync?.openClose;
  }

  open(model: monaco.editor.ITextModel) {
    if (this.state !== "ready" || !this.conn || !this.openClose) return;
    const uri = fileUri(model.uri.path);
    if (this.docs.has(uri)) return;
    this.docs.set(uri, model);
    void this.conn.notify("textDocument/didOpen", {
      textDocument: { uri, languageId: languageId(this.spec, model), version: model.getVersionId(), text: model.getValue() },
    } satisfies lsp.DidOpenTextDocumentParams);
    void this.pull(uri);
  }

  change(model: monaco.editor.ITextModel, e: monaco.editor.IModelContentChangedEvent) {
    const uri = fileUri(model.uri.path);
    if (!this.conn || this.docs.get(uri) !== model || this.syncKind === 0) return;
    // Monaco orders the changes so that applying them one after another works, as LSP does.
    const contentChanges: lsp.TextDocumentContentChangeEvent[] =
      this.syncKind === 2 ? e.changes.map((c) => ({ range: toRange(c.range), rangeLength: c.rangeLength, text: c.text })) : [{ text: model.getValue() }];
    void this.conn.notify("textDocument/didChange", {
      textDocument: { uri, version: model.getVersionId() },
      contentChanges,
    } satisfies lsp.DidChangeTextDocumentParams);
    this.pullSoon(uri);
  }

  close(model: monaco.editor.ITextModel) {
    const uri = fileUri(model.uri.path);
    if (this.docs.get(uri) !== model) return;
    this.docs.delete(uri);
    void this.conn?.notify("textDocument/didClose", { textDocument: { uri } } satisfies lsp.DidCloseTextDocumentParams);
    // A server that is asked for diagnostics sends none for a closed file, so they go here.
    if (this.pulls.delete(uri)) this.report(this.answered, uri, []);
    this.due.delete(uri);
  }

  save(model: monaco.editor.ITextModel) {
    const uri = fileUri(model.uri.path);
    if (!this.conn || this.docs.get(uri) !== model) return;
    const sync = this.capabilities?.textDocumentSync;
    const save = typeof sync === "object" ? sync.save : sync !== undefined;
    if (!save) return;
    const includeText = typeof save === "object" && !!save.includeText;
    void this.conn.notify("textDocument/didSave", {
      textDocument: { uri },
      ...(includeText && { text: model.getValue() }),
    } satisfies lsp.DidSaveTextDocumentParams);
  }

  // ---------- diagnostics a server waits to be asked for ----------

  private get diagnosticProvider(): lsp.DiagnosticOptions | null {
    const p = this.capabilities?.diagnosticProvider;
    return p && typeof p === "object" ? p : null;
  }

  /**
   * Asks for a document's diagnostics again once the edits pause. When the server says one
   * file's diagnostics depend on others, as a type checker's do, every open file's are.
   */
  private pullSoon(uri: string) {
    const provider = this.diagnosticProvider;
    if (!provider) return;
    if (provider.interFileDependencies) for (const u of this.docs.keys()) this.due.add(u);
    else this.due.add(uri);
    clearTimeout(this.pullTimer);
    this.pullTimer = setTimeout(() => {
      const due = [...this.due];
      this.due.clear();
      for (const u of due) void this.pull(u);
    }, PULL_DELAY);
  }

  /** Asks for every open document's diagnostics again, as a server can ask the client to. */
  private pullAll() {
    for (const uri of this.docs.keys()) void this.pull(uri);
  }

  /** Asks the server for a document's diagnostics, and passes them on as if it had sent them. */
  private async pull(uri: string) {
    const provider = this.diagnosticProvider;
    if (!provider || !this.conn || !this.docs.has(uri)) return;
    const conn = this.conn;
    const last = this.pulls.get(uri);
    const asked = (last?.asked ?? 0) + 1;
    this.pulls.set(uri, { ...last, asked });
    let report: lsp.DocumentDiagnosticReport;
    try {
      report = await conn.request<lsp.DocumentDiagnosticReport>("textDocument/diagnostic", {
        textDocument: { uri },
        ...(provider.identifier && { identifier: provider.identifier }),
        ...(last?.resultId && { previousResultId: last.resultId }),
      } satisfies lsp.DocumentDiagnosticParams);
    } catch (e) {
      // The server can ask to be asked again, as when the file changed while it was checking.
      const again = e instanceof ResponseError && (e.code === ErrorCodes.ServerCancelled || e.code === ErrorCodes.ContentModified);
      if (again && this.conn === conn && this.pulls.get(uri)?.asked === asked) this.pullSoon(uri);
      else if (!again && this.conn === conn) console.debug(`${this.spec.name}: no diagnostics for ${uri}:`, e);
      return;
    }
    // A later answer counts instead, and a closed file or a stopped server has none.
    if (this.conn !== conn || this.pulls.get(uri)?.asked !== asked) return;
    this.pulls.set(uri, { resultId: report?.resultId, asked });
    if (report?.kind === "full") this.report(this.answered, uri, report.items ?? []);
  }

  /**
   * Keeps the diagnostics the server sent for a file, or answered with, and passes them on
   * with the other kind, which still holds. Servers may escape an address otherwise than
   * Matrix does, so it is written as Matrix writes it.
   */
  private report(kind: Map<string, lsp.Diagnostic[]>, address: string, list: lsp.Diagnostic[]) {
    const path = uriPath(address);
    const uri = path === null ? address : fileUri(path);
    if (list.length) kind.set(uri, list);
    else kind.delete(uri);
    this.events.diagnostics(this, uri, [...(this.answered.get(uri) ?? []), ...(this.sent.get(uri) ?? [])]);
  }

  // ---------- the server's side ----------

  private handle(conn: Connection) {
    conn.onNotification("textDocument/publishDiagnostics", (p) => {
      const { uri, diagnostics } = p as lsp.PublishDiagnosticsParams;
      this.report(this.sent, uri, diagnostics ?? []);
    });
    conn.onNotification("window/showMessage", (p) => {
      const { type, message } = p as lsp.ShowMessageParams;
      // Errors and warnings; information is left to the log.
      if (type <= 2) this.events.message(this, message, type === 1);
      else console.info(`${this.spec.name}: ${message}`);
    });
    conn.onNotification("window/logMessage", (p) => console.debug(`${this.spec.name}: ${(p as lsp.LogMessageParams).message}`));
    conn.onRequest("workspace/configuration", (p) => (p as lsp.ConfigurationParams).items.map((item) => section(this.spec.settings, item.section)));
    conn.onRequest("workspace/workspaceFolders", () => [{ uri: fileUri(this.place.root), name: this.place.root.split("/").pop() || this.place.root }]);
    // Accepted, though nothing changes: the client asked for no dynamic registration.
    conn.onRequest("client/registerCapability", () => null);
    conn.onRequest("client/unregisterCapability", () => null);
    conn.onRequest("window/workDoneProgress/create", () => null);
    conn.onRequest("workspace/diagnostic/refresh", () => {
      this.pullAll();
      return null;
    });
    conn.onRequest("window/showMessageRequest", (p) => {
      const { type, message } = p as lsp.ShowMessageRequestParams;
      this.events.message(this, message, type === 1);
      return null;
    });
  }

  /** Takes in a message from the server process `id`. */
  receive(id: string, text: string) {
    if (id === this.proc) this.conn?.receive(text);
  }

  /** The server process ended. */
  exited(ev: LspExitEvent) {
    routes.delete(ev.id);
    if (ev.id !== this.proc) return;
    const wasReady = this.state === "ready";
    const handshake = this.handshakeError;
    this.handshakeError = "";
    this.drop();
    if (this.stopping) return;
    if (ev.code === NOT_FOUND && !wasReady) {
      this.missing();
      return;
    }
    if (handshake) {
      // Starting it again would fail the same way.
      this.error = handshake;
      this.setState("failed");
      return;
    }
    this.error = ev.stderr || ev.error || `It exited with status ${ev.code}.`;
    if (this.restarts < MAX_RESTARTS) {
      this.restarts++;
      void this.start();
    } else this.setState("failed");
  }

  /** Lets go of the process: its requests fail, and its documents and diagnostics go. */
  private drop() {
    if (this.proc) routes.delete(this.proc);
    this.proc = null;
    this.conn?.close(new Error(`${this.spec.name} stopped`));
    this.conn = null;
    this.capabilities = null;
    this.docs.clear();
    this.pulls.clear();
    this.sent.clear();
    this.answered.clear();
    this.due.clear();
    clearTimeout(this.pullTimer);
    this.outbox = Promise.resolve();
    this.events.cleared(this);
  }

  private setState(state: ServerState) {
    if (this.state === state) return;
    this.state = state;
    this.events.state(this);
  }
}
