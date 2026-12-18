// One language server for one workspace: starts it where the workspace is, runs the
// protocol's handshake, keeps the server in step with the open files, and starts it again
// if it crashes.
import { Events } from "@wailsio/runtime";
import type * as lsp from "vscode-languageserver-protocol";
import { AppEvents, LSP, errMsg, uid, type LspExitEvent } from "../api";
import type { monaco } from "../monaco-setup";
import { fileUri, toRange } from "./convert";
import { Connection, type CancellationToken } from "./jsonrpc";

/** A language server, as a plugin registers it (see docs/plugins.md). */
export interface ServerSpec {
  id: string;
  /** Shown in the status bar and in messages, e.g. "gopls". */
  name: string;
  /** Monaco's ids of the languages it serves, e.g. ["go"]. */
  languages: string[];
  command: string;
  args?: string[];
  /** Folders put in front of PATH, e.g. "$HOME/go/bin". */
  paths?: string[];
  initializationOptions?: unknown;
  /** What workspace/configuration answers, by section, e.g. { gopls: { … } }. */
  settings?: Record<string, unknown>;
  /** How to install it, offered when it isn't found. */
  install?: { command: string; label?: string };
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
  },
  workspace: { configuration: true, workspaceFolders: true },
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
    const { connId, root } = this.place;
    this.handshakeError = "";
    try {
      await LSP.Start({ id, connId, root, command: this.spec.command, args: this.spec.args ?? [], paths: this.spec.paths ?? [] });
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
      textDocument: { uri, languageId: model.getLanguageId(), version: model.getVersionId(), text: model.getValue() },
    } satisfies lsp.DidOpenTextDocumentParams);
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
  }

  close(model: monaco.editor.ITextModel) {
    const uri = fileUri(model.uri.path);
    if (this.docs.get(uri) !== model) return;
    this.docs.delete(uri);
    void this.conn?.notify("textDocument/didClose", { textDocument: { uri } } satisfies lsp.DidCloseTextDocumentParams);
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

  // ---------- the server's side ----------

  private handle(conn: Connection) {
    conn.onNotification("textDocument/publishDiagnostics", (p) => {
      const { uri, diagnostics } = p as lsp.PublishDiagnosticsParams;
      this.events.diagnostics(this, uri, diagnostics ?? []);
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
    this.outbox = Promise.resolve();
    this.events.cleared(this);
  }

  private setState(state: ServerState) {
    if (this.state === state) return;
    this.state = state;
    this.events.state(this);
  }
}
