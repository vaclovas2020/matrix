// The language servers of this window: those plugins registered, and a client for each in
// the open workspace. A server starts the first time a file of its languages opens, and
// stops when the workspace closes or disconnects, or when its plugin is disabled. When a
// server isn't installed, Matrix offers to install it in a terminal.
import type * as lsp from "vscode-languageserver-protocol";
import { create } from "zustand";
import { LSP, errMsg, uid } from "../api";
import * as buffers from "../buffers";
import { monaco } from "../monaco-setup";
import { confirmDialog, defaultTermKind, newTerminal, openFile, remoteConn, toast, useApp } from "../store";
import { LanguageClient, type ClientEvents, type Place, type ServerSpec, type ServerState } from "./client";
import { countProblems, modelUri, toMarker, uriPath } from "./convert";
import { setCheckedLanguages, setServed, type Served } from "./fallback";
import { disposePreviews, registerFeatures } from "./features";

/** A server as the status bar shows it. */
export interface ServerStatus {
  key: string;
  name: string;
  state: ServerState;
  where: string;
  error: string;
}

interface LanguageServersState {
  servers: ServerStatus[];
  /** Errors and warnings by file path, and by the client that reported them. */
  problems: Record<string, Record<string, { errors: number; warnings: number }>>;
}

export const useLanguageServers = create<LanguageServersState>(() => ({ servers: [], problems: {} }));

/** A server a plugin registered. */
interface Registration {
  key: string;
  plugin: string;
  spec: ServerSpec;
}

const registrations: Registration[] = [];

/** The client of each registration, in the open workspace. */
const clients = new Map<string, LanguageClient>();

/** What each ready client added to Monaco. */
const features = new Map<LanguageClient, monaco.IDisposable>();

/** The diagnostics of each client, by LSP address. */
const diagnostics = new Map<LanguageClient, Map<string, lsp.Diagnostic[]>>();

/** The servers whose install was already offered, as `server id@connection`. */
const offered = new Set<string>();

/** Where servers run now: the open workspace, or null. */
let place: Place | null = null;

let started = false;

// ---------- registrations ----------

function validate(spec: ServerSpec) {
  if (!spec || typeof spec !== "object") throw new Error("registerServer needs a server");
  for (const k of ["id", "name", "command"] as const)
    if (typeof spec[k] !== "string" || !spec[k].trim()) throw new Error(`A language server needs a ${k}`);
  if (!Array.isArray(spec.languages) || !spec.languages.length || spec.languages.some((l) => typeof l !== "string"))
    throw new Error("A language server needs the languages it serves");
  if (spec.languageIds !== undefined && (!spec.languageIds || typeof spec.languageIds !== "object" || Object.values(spec.languageIds).some((l) => typeof l !== "string")))
    throw new Error("A language server's languageIds map file extensions to language ids");
  if (registrations.some((r) => r.spec.id === spec.id)) throw new Error(`Something else already uses the id "${spec.id}"`);
}

/** Adds a plugin's language server. Returns what stops it and takes it away. */
export function registerServer(plugin: string, spec: ServerSpec): () => void {
  validate(spec);
  const reg: Registration = { key: uid(), plugin, spec: { ...spec, languages: [...spec.languages], ...(spec.languageIds && { languageIds: { ...spec.languageIds } }) } };
  registrations.push(reg);
  if (started) for (const model of openModels()) startFor(model);
  return () => {
    const i = registrations.indexOf(reg);
    if (i < 0) return;
    registrations.splice(i, 1);
    const client = clients.get(reg.key);
    clients.delete(reg.key);
    if (client) void client.stop();
    publish();
  };
}

// ---------- the open files ----------

/** Whether a model is an open file's, rather than a preview or something else. */
const isOpenFile = (model: monaco.editor.ITextModel) => model.uri.scheme === "remote" && buffers.get(model.uri.path)?.model === model;

const openModels = () => monaco.editor.getModels().filter(isOpenFile);

const serves = (spec: ServerSpec, model: monaco.editor.ITextModel) => spec.languages.includes(model.getLanguageId());

/** What each open file's model is subscribed to, to pass its edits on. */
const watched = new WeakMap<monaco.editor.ITextModel, monaco.IDisposable>();

function fileOpened(model: monaco.editor.ITextModel) {
  if (!isOpenFile(model) || watched.has(model)) return;
  watched.set(
    model,
    model.onDidChangeContent((e) => {
      for (const c of clients.values()) c.change(model, e);
    }),
  );
  showMarkers(model);
  startFor(model);
  for (const c of clients.values()) if (serves(c.spec, model)) c.open(model);
}

function fileClosed(model: monaco.editor.ITextModel) {
  watched.get(model)?.dispose();
  watched.delete(model);
  for (const c of clients.values()) c.close(model);
}

function fileSaved(path: string) {
  const model = buffers.get(path)?.model;
  if (model) for (const c of clients.values()) c.save(model);
}

/** Starts the servers of the model's language, if they aren't running yet. */
function startFor(model: monaco.editor.ITextModel) {
  if (!place) return;
  for (const reg of registrations) {
    if (clients.has(reg.key) || !serves(reg.spec, model)) continue;
    const client = new LanguageClient(reg.spec, place, events);
    clients.set(reg.key, client);
    void client.start();
  }
  publish();
}

// ---------- the workspace ----------

const placeOf = (s: ReturnType<typeof useApp.getState>): Place | null =>
  s.conn && s.root ? { connId: s.conn.id, root: s.root, where: remoteConn(s)?.label ?? "this Mac" } : null;

const samePlace = (a: Place | null, b: Place | null) => a?.connId === b?.connId && a?.root === b?.root;

/** The workspace changed, closed or lost its connection: its servers stop, and the new one's start. */
function workspaceChanged() {
  const next = placeOf(useApp.getState());
  if (samePlace(place, next)) return;
  place = next;
  for (const c of clients.values()) void c.stop();
  clients.clear();
  disposePreviews();
  if (place)
    for (const model of openModels()) {
      fileOpened(model);
      startFor(model);
    }
  publish();
}

// ---------- what clients report ----------

const events: ClientEvents = {
  state(client) {
    publish();
    if (client.state === "missing") void offerInstall(client);
  },
  ready(client) {
    features.get(client)?.dispose();
    features.set(client, registerFeatures(client, client.place.connId));
    for (const model of openModels()) if (serves(client.spec, model)) client.open(model);
    publish();
  },
  diagnostics(client, uri, list) {
    let byUri = diagnostics.get(client);
    if (!byUri) diagnostics.set(client, (byUri = new Map()));
    if (list.length) byUri.set(uri, list);
    else byUri.delete(uri);
    const path = uriPath(uri);
    const model = path === null ? null : monaco.editor.getModel(modelUri(path));
    if (model) monaco.editor.setModelMarkers(model, client.key, list.map(toMarker));
    publishProblems();
  },
  cleared(client) {
    features.get(client)?.dispose();
    features.delete(client);
    diagnostics.delete(client);
    monaco.editor.removeAllMarkers(client.key);
    publishProblems();
  },
  message(client, text, error) {
    toast(`${client.spec.name}: ${text}`, error);
  },
};

/** Shows on a model the diagnostics already reported for its file. */
function showMarkers(model: monaco.editor.ITextModel) {
  const uri = monaco.Uri.file(model.uri.path).toString();
  for (const [client, byUri] of diagnostics) {
    const list = byUri.get(uri);
    if (list) monaco.editor.setModelMarkers(model, client.key, list.map(toMarker));
  }
}

function publish() {
  const servers: ServerStatus[] = [...clients.values()].map((c) => ({
    key: c.key,
    name: c.spec.name,
    state: c.state,
    where: c.place.where,
    error: c.error,
  }));
  useLanguageServers.setState({ servers });
  // Monaco's own worker checks what no running server checks.
  setCheckedLanguages([...clients.values()].filter((c) => c.state === "ready").flatMap((c) => c.spec.languages));
}

/** Whether a running server has the model's file open and answers with the capability, so Monaco's worker needn't. */
const served: Served = (model, capability) => [...clients.values()].some((c) => c.has(model) && !!c.capabilities?.[capability]);

function publishProblems() {
  const problems: LanguageServersState["problems"] = {};
  for (const [client, byUri] of diagnostics) {
    for (const [uri, list] of byUri) {
      const path = uriPath(uri);
      if (path === null) continue;
      (problems[path] ??= {})[client.key] = countProblems(list);
    }
  }
  useLanguageServers.setState({ problems });
}

// ---------- installing ----------

/**
 * Offers to install a server that isn't there, once per server and connection, or again when
 * `ask` is set, as when its status-bar entry is clicked. Installing runs the plugin's command
 * in a terminal; when that ends, the server starts if it is found then.
 */
export async function offerInstall(client: LanguageClient, ask = false) {
  const key = `${client.spec.id}@${client.place.connId}`;
  if (offered.has(key) && !ask) return;
  offered.add(key);
  const { name, install } = client.spec;
  const { where } = client.place;
  if (!install) {
    toast(`${name} isn't installed on ${where}.`, true);
    return;
  }
  const choice = await confirmDialog(`${name} isn't installed`, `${name} isn't installed on ${where}. Install it?`, [
    { id: "install", label: install.label || "Install", primary: true },
    { id: "later", label: "Not now" },
  ], install.command);
  if (choice !== "install" || !current(client)) return;
  const tag = `lsp-install:${uid()}`;
  void newTerminal(defaultTermKind(), install.command, "panel", { title: install.label || `Install ${name}`, tag });
  const stop = useApp.subscribe((s) => {
    const term = s.terms.find((t) => t.tag === tag);
    if (term && !term.exited) return;
    stop();
    void installed(client);
  });
}

/** Whether a client still runs its server in the open workspace. */
const current = (client: LanguageClient) => [...clients.values()].includes(client);

/** Starts a server after its install ended, if it is found now. */
async function installed(client: LanguageClient) {
  if (!current(client)) return;
  const { spec, place: at } = client;
  let found = "";
  try {
    found = await LSP.Which(at.connId, spec.command, spec.paths ?? []);
  } catch (e) {
    toast(`Cannot check for ${spec.name}: ${errMsg(e)}`, true);
    return;
  }
  if (!current(client)) return;
  if (found) client.restart();
  else toast(`${spec.name} still isn't installed on ${at.where}.`, true);
}

/** What clicking a server's entry in the status bar does: offers the install, or starts a failed one again. */
export function retry(key: string) {
  const client = [...clients.values()].find((c) => c.key === key);
  if (client?.state === "missing") void offerInstall(client, true);
  else if (client?.state === "failed") client.restart();
}

// ---------- going to a definition ----------

/**
 * Opens the file a definition is in, when it is another than the editor's: Monaco asks for
 * that when going to it rather than peeking. The cursor goes to the definition once the
 * file's tab shows.
 */
export const opener: monaco.editor.ICodeEditorOpener = {
  openCodeEditor(_source, resource, at) {
    if (resource.scheme !== "remote") return false;
    if (at) {
      const range = "startLineNumber" in at ? at : { startLineNumber: at.lineNumber, startColumn: at.column, endLineNumber: at.lineNumber, endColumn: at.column };
      buffers.revealWhenShown(resource.path, range);
    }
    void openFile(resource.path);
    return true;
  },
};

// ---------- starting ----------

/** Follows the workspace and its open files. Called once, when the window loads. */
export function startLanguageServers() {
  if (started) return;
  started = true;
  setServed(served);
  monaco.editor.onDidCreateModel((model) => {
    // Once buffers.create has kept it, so it is known as an open file.
    queueMicrotask(() => fileOpened(model));
  });
  monaco.editor.onWillDisposeModel(fileClosed);
  monaco.editor.registerEditorOpener(opener);
  buffers.onSaved(fileSaved);
  useApp.subscribe((s, prev) => {
    if (s.conn !== prev.conn || s.root !== prev.root) workspaceChanged();
  });
  workspaceChanged();
}

/** Stops every server and forgets every registration; for tests. */
export function resetLanguageServers() {
  for (const c of clients.values()) void c.stop();
  clients.clear();
  registrations.splice(0);
  offered.clear();
  place = null;
  useLanguageServers.setState({ servers: [], problems: {} });
  setCheckedLanguages([]);
}
