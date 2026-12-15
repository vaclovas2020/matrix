import { create } from "zustand";
import { FS, SSH, Term, basename, errMsg, isInside, uid, type ClaudeSession, type ConnectionInfo, type FileContent } from "./api";

/** What the user asked to connect to (host may be a ~/.ssh/config alias). */
export interface Target {
  host: string;
  user: string;
  port: number;
}
import * as buffers from "./buffers";
import * as diffs from "./diffs";
import { isMarkdown } from "./markdown";
import * as terminals from "./terminals";

/** Stands in for an SSH connection when a folder on this Mac is open (id = LocalID in Go). */
const LOCAL: ConnectionInfo = { id: "local", label: "This Mac", host: "", user: "", port: 0, home: "" };

export function isLocal(conn: ConnectionInfo | null): boolean {
  return conn?.id === LOCAL.id;
}

export interface OpenFile {
  path: string;
  name: string;
  mtime: number;
  dirty: boolean;
  /** Set when the file can't be edited (binary / too large). */
  notice?: string;
  /** Set for an image, which is shown rather than edited. */
  image?: { size: number };
}

/** Whether a tab is a text editor: not an image, nor a file that can't be edited. */
export const isEditable = (f: OpenFile) => !f.notice && !f.image;

export interface TermTab {
  id: string;
  kind: "local" | "remote";
  title: string;
  exited: boolean;
  /** Where the tab is shown: the bottom panel, or the main area next to the file tabs. */
  place: TermPlace;
  /** The Claude Code session the terminal resumed. */
  session?: string;
}

/** How a file changed, shown in the main area: in a commit, or not committed yet. */
export interface DiffTab {
  key: string;
  /** Root of the repository. */
  root: string;
  /** Relative to the root. origPath is set if the file was renamed. status is git's one-letter code. */
  file: { path: string; origPath: string; status: string };
  /** The commit that made the change; null for a change not committed yet. */
  commit: { hash: string; shortHash: string; subject: string } | null;
  /** For a change not committed yet: whether it is the staged one, or the one in the working tree. */
  staged: boolean;
}

export type SidebarView = "files" | "git" | "claude";

const sidebarViews: SidebarView[] = ["files", "git", "claude"];

export type TermPlace = "panel" | "editor";

/** Key of a terminal's tab in the main area. File tabs use their path, which starts with "/". */
export const termKey = (id: string) => `term:${id}`;

/** Tabs of the main area with one of the app's own pages. A page's name is its tab's key. */
export type Page = "about" | "changelog";
export const ABOUT_KEY: Page = "about";
export const CHANGELOG_KEY: Page = "changelog";

const pageTitles: Record<Page, string> = { about: "About Matrix", changelog: "Release Notes" };

/** Whether a tab's key is a page's. */
export const isPage = (key: string | null): key is Page => !!key && key in pageTitles;

export const pageTitle = (page: Page) => pageTitles[page];

/** Key of a blank tab of the main area, which offers what to open in it. */
const blankKey = (id: string) => `new:${id}`;

/** Whether a tab's key is a blank tab's. */
export const isBlank = (key: string | null) => !!key?.startsWith("new:");

export const BLANK_TITLE = "New Tab";

/** Key of a diff's tab in the main area. source is the commit's hash, or "staged" or "changes". */
export const diffKey = (source: string, path: string) => `diff:${source}:${path}`;

/** What diffKey() takes as the source of a diff. */
export const diffSource = (d: Pick<DiffTab, "commit" | "staged">) => d.commit?.hash ?? (d.staged ? "staged" : "changes");

export interface DialogButton {
  id: string;
  label: string;
  primary?: boolean;
  danger?: boolean;
}

export type Dialog =
  | {
      kind: "prompt";
      title: string;
      label?: string;
      initial: string;
      secret?: boolean;
      /** A checkbox below the field, and whether it starts ticked. */
      option?: { label: string; checked: boolean };
      /** The text, or null if cancelled, and whether the checkbox was ticked. */
      resolve: (v: string | null, checked?: boolean) => void;
    }
  | { kind: "confirm"; title: string; message: string; detail?: string; buttons: DialogButton[]; resolve: (id: string | null) => void };

interface State {
  conn: ConnectionInfo | null;
  target: Target | null;
  root: string | null;
  files: OpenFile[];
  diffs: DiffTab[];
  /**
   * Current tab of the main area: a file path, diffKey() of a diff, termKey(id) of a terminal
   * shown there, a Page, or a blank tab's key.
   */
  active: string | null;
  /** The app's own pages open in the main area, in the order they were opened. */
  pages: Page[];
  /** Keys of the blank tabs, in the order they were opened. */
  blanks: string[];
  /** The version that ran before an update, while the release notes greet the new one. */
  changelogSince: string | null;
  terms: TermTab[];
  /** Current tab of the terminal panel. */
  activeTerm: string | null;
  /** Terminal whose tab is being dragged. */
  draggingTerm: string | null;
  terminalOpen: boolean;
  /** What the sidebar shows, and whether it is shown at all. */
  sidebarView: SidebarView;
  sidebarOpen: boolean;
  /** Changes when files were added or removed by something other than the file tree. */
  treeVersion: number;
  cursor: { line: number; col: number } | null;
  language: string;
  dialog: Dialog | null;
  toast: { id: string; text: string; error: boolean } | null;
  /** recentKey() of the workspace being reopened at launch, or opened from File › Recent Workspaces. */
  restoring: string | null;
  /** Changes when the list of recent workspaces changes, in this window or another. */
  recentVersion: number;
  /** Running version and any update downloaded in the background, waiting for a restart. */
  update: { version: string; enabled: boolean; ready: string; busy: boolean };
  /** Whether edited files are saved by themselves; the same in every window and workspace. */
  autoSave: boolean;
  /** Whether markdown files show their preview rather than their text; the same in every window. */
  markdownPreview: boolean;
  /** Git › Auto-Pull and Auto-Fetch (see autoSync in git.ts); the same in every window and workspace. */
  autoPull: boolean;
  autoFetch: boolean;
}

/** Where the auto-save setting is kept: "1" when it is on. */
export const AUTO_SAVE_KEY = "matrix.autoSave";

/** Where the choice between a markdown file's text and its preview is kept: "1" for the preview. */
export const MARKDOWN_PREVIEW_KEY = "matrix.markdownPreview";

/** Where Git › Auto-Pull and Auto-Fetch are kept: "1" when they are on. */
export const AUTO_PULL_KEY = "matrix.autoPull";
export const AUTO_FETCH_KEY = "matrix.autoFetch";

export const useApp = create<State>(() => ({
  conn: null,
  target: null,
  root: null,
  files: [],
  diffs: [],
  active: null,
  pages: [],
  blanks: [],
  changelogSince: null,
  terms: [],
  activeTerm: null,
  draggingTerm: null,
  terminalOpen: false,
  sidebarView: "files",
  sidebarOpen: true,
  treeVersion: 0,
  cursor: null,
  language: "",
  dialog: null,
  toast: null,
  restoring: null,
  recentVersion: 0,
  update: { version: "", enabled: false, ready: "", busy: false },
  autoSave: localStorage.getItem(AUTO_SAVE_KEY) === "1",
  markdownPreview: localStorage.getItem(MARKDOWN_PREVIEW_KEY) === "1",
  autoPull: localStorage.getItem(AUTO_PULL_KEY) === "1",
  autoFetch: localStorage.getItem(AUTO_FETCH_KEY) === "1",
}));

const set = useApp.setState;
const get = useApp.getState;

/** Selector: the live SSH connection, or null when disconnected or working locally. */
export const remoteConn = (s: State) => (isLocal(s.conn) ? null : s.conn);

const inPlace = (terms: TermTab[], place: TermPlace) => terms.filter((t) => t.place === place);

/** Tabs of the main area in display order: files, diffs, terminals, the app's pages, then blank tabs. */
const mainTabs = (s: Pick<State, "files" | "diffs" | "terms" | "pages" | "blanks">) => [
  ...s.files.map((f) => f.path),
  ...s.diffs.map((d) => d.key),
  ...inPlace(s.terms, "editor").map((t) => termKey(t.id)),
  ...s.pages,
  ...s.blanks,
];

/** Whether a folder is open, locally or on a host: what blank tabs need. */
export const hasWorkspace = (s: Pick<State, "conn" | "root">) => !!s.conn && !!s.root;

/** The tab to show after `current` left `before`: the same one if it's still there, else its neighbour. */
function nextTab(before: string[], after: string[], current: string | null): string | null {
  if (current === null || after.includes(current)) return current;
  const idx = before.indexOf(current);
  return after[idx] ?? after[after.length - 1] ?? null;
}

// ---------- feedback ----------

let toastTimer: number | undefined;
export function toast(text: string, error = false) {
  set({ toast: { id: uid(), text, error } });
  window.clearTimeout(toastTimer);
  toastTimer = window.setTimeout(() => set({ toast: null }), error ? 6000 : 2500);
}

export function promptText(title: string, initial = "", opts: { label?: string; secret?: boolean } = {}) {
  return new Promise<string | null>((resolve) =>
    set({ dialog: { kind: "prompt", title, initial, ...opts, resolve: (v) => (set({ dialog: null }), resolve(v)) } }),
  );
}

/** Asks for text with a checkbox below the field. Resolves to both, or null if cancelled. */
export function promptWithOption(
  title: string,
  option: { label: string; checked: boolean },
  opts: { label?: string; secret?: boolean } = {},
) {
  return new Promise<{ value: string; checked: boolean } | null>((resolve) =>
    set({
      dialog: {
        kind: "prompt",
        title,
        initial: "",
        ...opts,
        option,
        resolve: (v, checked) => (set({ dialog: null }), resolve(v === null ? null : { value: v, checked: !!checked })),
      },
    }),
  );
}

export function confirmDialog(title: string, message: string, buttons: DialogButton[], detail?: string) {
  return new Promise<string | null>((resolve) =>
    set({ dialog: { kind: "confirm", title, message, detail, buttons, resolve: (v) => (set({ dialog: null }), resolve(v)) } }),
  );
}

// ---------- sidebar ----------

export function toggleSidebar(open = !get().sidebarOpen) {
  set({ sidebarOpen: open });
}

/** Shows a view in the sidebar, or hides the sidebar if that view is already shown. */
export function selectSidebarView(view: SidebarView) {
  set((s) => ({ sidebarView: view, sidebarOpen: !(s.sidebarOpen && s.sidebarView === view) }));
}

export function refreshTree() {
  set((s) => ({ treeVersion: s.treeVersion + 1 }));
}

// ---------- workspace ----------

export function setConnection(conn: ConnectionInfo, target: Target) {
  set({ conn, target });
}

/**
 * Shows a folder of `conn`, with the tabs and sidebar it had when it was last open; ignored if
 * the workspace was switched while it was being resolved. Resolves once the tabs are back.
 */
export async function openFolder(conn: ConnectionInfo, path: string) {
  if (get().conn?.id !== conn.id) return;
  set({ root: path });
  rememberRecent();
  const session = loadSessions()[currentKey() ?? ""];
  if (!session) return;
  restoringTabs++;
  try {
    set({ sidebarView: sidebarViews.includes(session.sidebarView) ? session.sidebarView : "files", sidebarOpen: session.sidebarOpen !== false });
    // Its shells are gone: an open panel gets a new one in this workspace.
    if (typeof session.terminalOpen === "boolean") toggleTerminal(session.terminalOpen);
    await restoreTabs(conn, path, session);
  } finally {
    restoringTabs--;
    saveSession();
  }
}

/** Reopens the file tabs a workspace had, in their order, before any the user opened meanwhile. */
async function restoreTabs(conn: ConnectionInfo, root: string, session: Session) {
  const paths = Array.isArray(session.files) ? session.files.filter((p) => typeof p === "string") : [];
  if (!paths.length) return;
  const activeBefore = get().active;
  const read = await Promise.all(paths.map((p) => FS.ReadFile(conn.id, p).catch(() => null)));
  const s = get();
  // The workspace may have been switched meanwhile; the same path there is another file.
  if (s.conn?.id !== conn.id || s.root !== root) return;
  const tabs: OpenFile[] = [];
  paths.forEach((path, i) => {
    const fc = read[i];
    if (!fc || s.files.some((f) => f.path === path) || tabs.some((t) => t.path === path)) return;
    tabs.push(tabFor(path, fc));
  });
  const files = [...tabs, ...s.files];
  // A tab the user switched to meanwhile stays the current one.
  const saved = files.some((f) => f.path === session.active) ? session.active : (tabs[0]?.path ?? null);
  set({ files, active: s.active === activeBefore && saved ? saved : s.active });
}

let picking = false;

/** Asks for a file or folder on this Mac and opens it. A file opens together with its folder. */
export async function openLocal() {
  if (picking) return;
  picking = true;
  try {
    const { root, file } = await FS.PickLocal();
    if (root) await openLocalFolder(root, file);
  } catch (e) {
    toast(`Cannot open: ${errMsg(e)}`, true);
  } finally {
    picking = false;
  }
}

/** Replaces the current workspace with a local folder, unless `file` is already inside it. */
export async function openLocalFolder(root: string, file = "") {
  const s = get();
  const inWorkspace =
    isLocal(s.conn) && !!s.root && (root === s.root || (!!file && isInside(file, s.root)));
  if (!inWorkspace) {
    if (!(await closeWorkspaceToOpen("local files"))) return;
    set({ conn: LOCAL });
    await openFolder(LOCAL, root);
  }
  if (file) await openFile(file);
}

/**
 * Closes the workspace so that `what` can open in its place. A remote one asks first, as its
 * terminals close too. Returns false if the user cancelled.
 */
export async function closeWorkspaceToOpen(what: string): Promise<boolean> {
  const s = get();
  if (s.target) {
    const choice = await confirmDialog(
      "Close remote workspace?",
      `Opening ${what} disconnects from ${s.conn?.label ?? s.target.host} and closes its terminals.`,
      [
        { id: "close", label: "Disconnect & Open", primary: true },
        { id: "cancel", label: "Cancel" },
      ],
    );
    if (choice !== "close") return false;
  }
  return disconnect();
}

/** Closes the workspace: editors and remote terminals. Returns false if the user cancelled. */
export async function disconnect(): Promise<boolean> {
  const { conn, root } = get();
  if (!conn && !root) return true;
  if (!(await confirmDiscardAll())) return false;
  forgetLast();
  for (const f of get().files) buffers.dispose(f.path);
  for (const d of get().diffs) diffs.dispose(d.key);
  set((s) => ({
    files: [],
    diffs: [],
    blanks: [],
    // Local terminals in the main area and the app's pages stay open.
    active: nextTab(mainTabs(s), mainTabs({ files: [], diffs: [], terms: s.terms, pages: s.pages, blanks: [] }), s.active),
    root: null,
    conn: null,
    target: null,
    cursor: null,
    language: "",
  }));
  // After the workspace is closed, so its session keeps the terminal panel as it was.
  for (const t of get().terms.filter((t) => t.kind === "remote")) closeTerminal(t.id);
  if (conn && !isLocal(conn)) await SSH.Disconnect(conn.id).catch(() => {});
  return true;
}

/** Called when the backend reports a dropped connection. */
export function connectionLost(id: string) {
  if (get().conn?.id !== id) return;
  toast("Connection lost. Unsaved changes are kept — reconnect to save them.", true);
  set({ conn: null });
}

// ---------- recent workspaces ----------

export interface Recent extends Target {
  label: string;
  root: string;
  /** A folder on this Mac; the host fields are empty. */
  local?: boolean;
}

/** Identifies a recent workspace. */
export const recentKey = (r: Recent) => `recent:${r.label}:${r.root}`;

const RECENT_KEY = "matrix.recent";
/** The workspace opened last in any window, until the user closes it. */
const LAST_KEY = "matrix.last";
/** Set in a window's session once it has looked for a workspace to reopen. */
const RESTORED_KEY = "matrix.restored";
/** Set in a window's session once it has done what the Dock menu opened it for. */
const DOCK_KEY = "matrix.dock-request";

export function loadRecent(): Recent[] {
  try {
    return JSON.parse(localStorage.getItem(RECENT_KEY) ?? "[]") as Recent[];
  } catch {
    return [];
  }
}

/** The recent entry of this window's workspace, or null when none is open. */
function currentRecent(s: Pick<State, "conn" | "target" | "root"> = get()): Recent | null {
  const { conn, target, root } = s;
  if (!conn || !root) return null;
  if (isLocal(conn)) return { host: "", user: "", port: 0, label: conn.label, root, local: true };
  if (target) return { ...target, label: conn.label, root };
  return null;
}

function currentKey(s?: Pick<State, "conn" | "target" | "root">) {
  const entry = currentRecent(s);
  return entry && recentKey(entry);
}

/** Whether `r` is the workspace open in this window. */
export const isOpenHere = (r: Recent) => currentKey() === recentKey(r);

/** Tells this window's views and menu that the list of recent workspaces changed. */
export function recentChanged() {
  set((s) => ({ recentVersion: s.recentVersion + 1 }));
}

function rememberRecent() {
  const entry = currentRecent();
  if (!entry) return;
  const list = [entry, ...loadRecent().filter((r) => !(r.label === entry.label && r.root === entry.root))].slice(0, 12);
  localStorage.setItem(RECENT_KEY, JSON.stringify(list));
  localStorage.setItem(LAST_KEY, JSON.stringify(entry));
  // Only workspaces still in the list keep their tabs.
  const keep = new Set(list.map(recentKey));
  const sessions = loadSessions();
  for (const key of Object.keys(sessions)) if (!keep.has(key)) delete sessions[key];
  storeSessions(sessions);
  recentChanged();
}

function loadLast(): Recent | null {
  try {
    return JSON.parse(localStorage.getItem(LAST_KEY) ?? "null") as Recent | null;
  } catch {
    return null;
  }
}

/** The user closed this window's workspace: don't reopen it at the next launch. */
function forgetLast() {
  const { conn, target, root } = get();
  const last = loadLast();
  if (!last || last.root !== root) return;
  const same = last.local ? isLocal(conn) : !isLocal(conn) && last.host === target?.host && last.port === target.port;
  if (same) localStorage.removeItem(LAST_KEY);
}

/**
 * The workspace to open when this window loads, once: a reloaded window starts empty. A
 * window opened from Recent Workspaces in the Dock menu loads with "?new&open=<recentKey>"
 * and opens that one, if it is still in the list. Other windows opened from New Window load
 * with "?new" and start empty. The window the app opens at launch reopens the workspace
 * open last, local or on an SSH host.
 */
export function workspaceToRestore(): Recent | null {
  if (sessionStorage.getItem(RESTORED_KEY)) return null;
  sessionStorage.setItem(RESTORED_KEY, "1");
  const params = new URLSearchParams(window.location.search);
  const open = params.get("open");
  if (open !== null) return loadRecent().find((r) => recentKey(r) === open) ?? null;
  if (params.has("new")) return null;
  return loadLast();
}

/** What a window opened from the Dock menu should do: connect to an SSH host, or ask for a local file or folder. */
export type DockRequest = { host: string } | { pick: true };

/**
 * What the Dock menu opened this window for, once: a reloaded window starts empty. SSH
 * Hosts opens a window with "?new&host=<alias>", and Open File or Folder… one with
 * "?new&pick". Recent Workspaces is left to workspaceToRestore.
 */
export function dockRequest(): DockRequest | null {
  if (sessionStorage.getItem(DOCK_KEY)) return null;
  sessionStorage.setItem(DOCK_KEY, "1");
  const params = new URLSearchParams(window.location.search);
  const host = params.get("host");
  if (host) return { host };
  if (params.has("pick")) return { pick: true };
  return null;
}

export function forgetRecent(r: Recent) {
  const list = loadRecent().filter((x) => !(x.label === r.label && x.root === r.root));
  localStorage.setItem(RECENT_KEY, JSON.stringify(list));
  const last = loadLast();
  if (last?.label === r.label && last.root === r.root) localStorage.removeItem(LAST_KEY);
  const sessions = loadSessions();
  delete sessions[recentKey(r)];
  storeSessions(sessions);
  recentChanged();
}

/**
 * Empties the list of recent workspaces, with the tabs they had. The workspace open in this
 * window keeps its tabs, and the one open last is still reopened at launch.
 */
export function clearRecent() {
  localStorage.setItem(RECENT_KEY, "[]");
  const key = currentKey();
  const sessions = loadSessions();
  storeSessions(key && sessions[key] ? { [key]: sessions[key] } : {});
  recentChanged();
}

// ---------- workspace sessions ----------

/** What a workspace had open when it was last used, so opening it again brings it back. */
interface Session {
  files: string[];
  /** The current file tab. */
  active: string | null;
  sidebarView: SidebarView;
  sidebarOpen: boolean;
  /** Whether the terminal panel is open; missing in sessions saved before it was remembered. */
  terminalOpen?: boolean;
}

/** Sessions by recentKey() of their workspace. */
const SESSIONS_KEY = "matrix.sessions";

/** How many workspaces are having their tabs reopened; the half-restored state isn't saved. */
let restoringTabs = 0;

function loadSessions(): Record<string, Session> {
  try {
    const v: unknown = JSON.parse(localStorage.getItem(SESSIONS_KEY) ?? "{}");
    return v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, Session>) : {};
  } catch {
    return {};
  }
}

function storeSessions(sessions: Record<string, Session>) {
  localStorage.setItem(SESSIONS_KEY, JSON.stringify(sessions));
}

/** Saves the tabs and sidebar of this window's workspace. */
function saveSession(s: State = get()) {
  if (restoringTabs > 0) return;
  const key = currentKey(s);
  if (!key) return;
  const active = s.files.some((f) => f.path === s.active) ? s.active : null;
  const sessions = loadSessions();
  sessions[key] = { files: s.files.map((f) => f.path), active, sidebarView: s.sidebarView, sidebarOpen: s.sidebarOpen, terminalOpen: s.terminalOpen };
  storeSessions(sessions);
}

useApp.subscribe((s, prev) => {
  const changed =
    s.files !== prev.files ||
    s.active !== prev.active ||
    s.sidebarView !== prev.sidebarView ||
    s.sidebarOpen !== prev.sidebarOpen ||
    s.terminalOpen !== prev.terminalOpen;
  // Closing the workspace clears root before anything else changes, so its session is kept.
  if (changed && s.root === prev.root) saveSession(s);
});

// ---------- files ----------

export async function openFile(path: string) {
  const { conn, files } = get();
  if (!conn) return;
  if (files.some((f) => f.path === path)) {
    set({ active: path });
    return;
  }
  try {
    const fc = await FS.ReadFile(conn.id, path);
    // The workspace may have been switched meanwhile; the same path there is another file.
    if (get().conn?.id !== conn.id) return;
    // Another click may have opened it meanwhile.
    if (get().files.some((f) => f.path === path)) return set({ active: path });
    const tab = tabFor(path, fc);
    set((s) => ({ files: [...s.files, tab], active: path }));
  } catch (e) {
    toast(`Cannot open ${basename(path)}: ${errMsg(e)}`, true);
  }
}

/** A tab for a file just read: an editor, an image, or a notice when the file can't be edited. */
function tabFor(path: string, fc: FileContent): OpenFile {
  if (fc.image) return { path, name: basename(path), mtime: fc.mtime, dirty: false, image: { size: fc.size } };
  let notice: string | undefined;
  if (fc.tooLarge) notice = `This file is too large to edit (${(fc.size / 1048576).toFixed(1)} MB).`;
  else if (fc.binary) notice = "This file is binary or uses an unsupported text encoding.";
  else buffers.create(path, fc.content, (dirty) => markDirty(path, dirty));
  return { path, name: basename(path), mtime: fc.mtime, dirty: false, notice };
}

function markDirty(path: string, dirty: boolean) {
  set((s) => ({ files: s.files.map((f) => (f.path === path && f.dirty !== dirty ? { ...f, dirty } : f)) }));
  if (dirty) scheduleAutoSave(path);
  else cancelAutoSave(path);
}

// ---------- auto-save ----------

/** How long after the last edit an edited file is saved, when auto-save is on. */
export const AUTO_SAVE_DELAY = 1000;

const autoSaveTimers = new Map<string, ReturnType<typeof setTimeout>>();
/** Files being saved by auto-save. */
const autoSaving = new Set<string>();

/** Saves the file once no edit has come for AUTO_SAVE_DELAY, if auto-save is on. */
function scheduleAutoSave(path: string) {
  if (!get().autoSave) return;
  cancelAutoSave(path);
  autoSaveTimers.set(
    path,
    setTimeout(() => {
      autoSaveTimers.delete(path);
      void autoSaveFile(path);
    }, AUTO_SAVE_DELAY),
  );
}

function cancelAutoSave(path: string) {
  clearTimeout(autoSaveTimers.get(path));
  autoSaveTimers.delete(path);
}

async function autoSaveFile(path: string) {
  const s = get();
  // Without a connection the edits wait for a reconnect, as they do without auto-save.
  if (!s.autoSave || !s.conn || !s.files.some((f) => f.path === path && f.dirty)) return;
  // Edits made while the file is being saved are saved after it, so two writes never race.
  if (autoSaving.has(path)) return scheduleAutoSave(path);
  autoSaving.add(path);
  try {
    // A failed save isn't tried again until the next edit, so a conflict asks only once.
    if ((await saveFile(path)) && get().files.some((f) => f.path === path && f.dirty)) scheduleAutoSave(path);
  } finally {
    autoSaving.delete(path);
  }
}

/** Turns auto-save on or off in every window. Turning it on saves the files already edited. */
export function setAutoSave(on: boolean) {
  localStorage.setItem(AUTO_SAVE_KEY, on ? "1" : "0");
  applyAutoSave(on);
}

function applyAutoSave(on: boolean) {
  set({ autoSave: on });
  if (on) {
    for (const f of get().files) if (f.dirty) scheduleAutoSave(f.path);
  } else {
    for (const path of autoSaveTimers.keys()) cancelAutoSave(path);
  }
}

/** Shows markdown files as their preview, or as text, in every window. */
export function setMarkdownPreview(on: boolean) {
  localStorage.setItem(MARKDOWN_PREVIEW_KEY, on ? "1" : "0");
  set({ markdownPreview: on });
}

/** Turns pulling in the background on or off in every window. */
export function setAutoPull(on: boolean) {
  localStorage.setItem(AUTO_PULL_KEY, on ? "1" : "0");
  set({ autoPull: on });
}

/** Turns fetching in the background on or off in every window. */
export function setAutoFetch(on: boolean) {
  localStorage.setItem(AUTO_FETCH_KEY, on ? "1" : "0");
  set({ autoFetch: on });
}

/** Whether the tab in front is a markdown file, which can show its preview. */
export function canPreview(s: Pick<State, "files" | "active"> = get()) {
  const file = s.files.find((f) => f.path === s.active);
  return !!file && isEditable(file) && isMarkdown(file.path);
}

/** ⇧⌘V: switches between a markdown file's text and its preview. */
export function toggleMarkdownPreview() {
  if (canPreview()) setMarkdownPreview(!get().markdownPreview);
}

// Other windows share the settings: follow them when one of them changes them.
window.addEventListener("storage", (e) => {
  if (e.key === AUTO_SAVE_KEY) applyAutoSave(e.newValue === "1");
  else if (e.key === MARKDOWN_PREVIEW_KEY) set({ markdownPreview: e.newValue === "1" });
  else if (e.key === AUTO_PULL_KEY) set({ autoPull: e.newValue === "1" });
  else if (e.key === AUTO_FETCH_KEY) set({ autoFetch: e.newValue === "1" });
});

export async function saveFile(path = get().active ?? "", force = false): Promise<boolean> {
  const { conn, files } = get();
  const file = files.find((f) => f.path === path);
  if (!file || !isEditable(file)) return false;
  if (!conn) {
    toast("Not connected — reconnect to save.", true);
    return false;
  }
  const { content, version } = buffers.snapshot(path);
  try {
    const res = await FS.WriteFile(conn.id, path, content, force ? 0 : file.mtime);
    if (res.conflict) {
      const choice = await confirmDialog(
        isLocal(conn) ? "File changed on disk" : "File changed on the server",
        `${file.name} was modified ${isLocal(conn) ? "by another program" : "on the remote host"} since you opened it.`,
        [
          { id: "overwrite", label: "Overwrite", danger: true },
          { id: "reload", label: "Discard mine & reload" },
          { id: "cancel", label: "Cancel", primary: true },
        ],
      );
      if (choice === "overwrite") return saveFile(path, true);
      if (choice === "reload") await reloadFile(path);
      return false;
    }
    buffers.markSaved(path, version);
    // Still dirty if the user kept typing while the save was in flight.
    const dirty = buffers.isDirty(path);
    set((s) => ({ files: s.files.map((f) => (f.path === path ? { ...f, mtime: res.mtime, dirty } : f)) }));
    return true;
  } catch (e) {
    toast(`Save failed: ${errMsg(e)}`, true);
    return false;
  }
}

export async function reloadFile(path: string) {
  const { conn } = get();
  if (!conn) return;
  try {
    const fc = await FS.ReadFile(conn.id, path);
    if (fc.binary || fc.tooLarge || fc.image) throw new Error("file is no longer editable text");
    buffers.replaceContent(path, fc.content);
    set((s) => ({ files: s.files.map((f) => (f.path === path ? { ...f, mtime: fc.mtime, dirty: false } : f)) }));
  } catch (e) {
    toast(`Reload failed: ${errMsg(e)}`, true);
  }
}

/** Brings open editors under `dir` up to date after git changed files. Unsaved edits are kept. */
export async function syncOpenFiles(dir: string) {
  const { conn } = get();
  if (!conn) return;
  const sameText = (a: string, b: string) => a.replace(/\r\n/g, "\n") === b.replace(/\r\n/g, "\n");
  const open = get().files.filter((f) => !f.dirty && isInside(f.path, dir));
  await Promise.all(
    open.map(async (file) => {
      const { path } = file;
      const fc = await FS.ReadFile(conn.id, path).catch((e) =>
        // Local disk and SFTP word it differently.
        /no such file|does not exist/i.test(errMsg(e)) ? ("gone" as const) : null,
      );
      const now = get().files.find((f) => f.path === path);
      if (!fc || get().conn?.id !== conn.id || !now || now.dirty) return;
      if (fc === "gone") return fileDeleted(path);
      if (file.image) {
        // Shown again from the file, if it changed.
        if (fc.image && fc.mtime !== now.mtime)
          set((s) => ({ files: s.files.map((f) => (f.path === path ? { ...f, mtime: fc.mtime, image: { size: fc.size } } : f)) }));
        return;
      }
      const editable = !fc.binary && !fc.tooLarge && !fc.image;
      if (editable === !!file.notice) return fileDeleted(path); // can't be shown the same way any more
      // Times are in whole seconds, so also compare the text.
      if (editable && (fc.mtime !== now.mtime || !sameText(buffers.snapshot(path).content, fc.content))) {
        buffers.replaceContent(path, fc.content);
        set((s) => ({ files: s.files.map((f) => (f.path === path ? { ...f, mtime: fc.mtime, dirty: false } : f)) }));
      }
    }),
  );
}

export async function closeFile(path: string) {
  const file = get().files.find((f) => f.path === path);
  if (!file) return;
  if (file.dirty) {
    const choice = await confirmDialog("Unsaved changes", `Save changes to ${file.name}?`, [
      { id: "save", label: "Save", primary: true },
      { id: "discard", label: "Don't Save", danger: true },
      { id: "cancel", label: "Cancel" },
    ]);
    if (choice === "save" && !(await saveFile(path))) return;
    if (choice !== "save" && choice !== "discard") return;
  }
  buffers.dispose(path);
  set((s) => {
    const files = s.files.filter((f) => f.path !== path);
    return { files, active: nextTab(mainTabs(s), mainTabs({ ...s, files }), s.active) };
  });
}

/** Paths under `oldPath` were renamed to `newPath` on disk: retarget open editors. */
export function fileRenamed(oldPath: string, newPath: string) {
  const map = (p: string) => (p === oldPath ? newPath : p.startsWith(oldPath + "/") ? newPath + p.slice(oldPath.length) : p);
  for (const f of get().files) {
    const np = map(f.path);
    if (np !== f.path) buffers.rename(f.path, np, (dirty) => markDirty(np, dirty));
  }
  set((s) => ({
    files: s.files.map((f) => ({ ...f, path: map(f.path), name: basename(map(f.path)) })),
    active: s.active ? map(s.active) : null,
  }));
}

/** Files under `path` were deleted on disk: close their editors without prompting. */
export function fileDeleted(path: string) {
  const gone = (p: string) => p === path || p.startsWith(path + "/");
  for (const f of get().files) if (gone(f.path)) buffers.dispose(f.path);
  set((s) => {
    const files = s.files.filter((f) => !gone(f.path));
    return { files, active: nextTab(mainTabs(s), mainTabs({ ...s, files }), s.active) };
  });
}

export async function confirmDiscardAll(): Promise<boolean> {
  const dirty = get().files.filter((f) => f.dirty);
  if (!dirty.length) return true;
  const choice = await confirmDialog(
    "Unsaved changes",
    `${dirty.length} file(s) have unsaved changes.`,
    [
      { id: "save", label: "Save All", primary: true },
      { id: "discard", label: "Discard", danger: true },
      { id: "cancel", label: "Cancel" },
    ],
    dirty.map((f) => f.path).join("\n"),
  );
  if (choice === "save") {
    for (const f of dirty) if (!(await saveFile(f.path))) return false;
    return true;
  }
  return choice === "discard";
}

// ---------- terminals ----------

/** Where new terminals run: on the remote host when connected, else on this Mac. */
export function defaultTermKind(): "local" | "remote" {
  return remoteConn(get()) ? "remote" : "local";
}

export function toggleTerminal(open = !get().terminalOpen) {
  set({ terminalOpen: open });
  if (open && inPlace(get().terms, "panel").length === 0) void newTerminal(defaultTermKind());
}

/** State that makes a terminal the current tab of its area. */
const showTerm = (id: string, place: TermPlace) =>
  place === "editor" ? { active: termKey(id) } : { activeTerm: id, terminalOpen: true };

export async function newTerminal(
  kind: "local" | "remote",
  command?: string,
  place: TermPlace = "panel",
  opts: { title?: string; session?: string } = {},
) {
  const { root } = get();
  const conn = remoteConn(get());
  if (kind === "remote" && !conn) {
    toast("Connect to a host to open a remote terminal.", true);
    return;
  }
  const id = uid();
  const n = get().terms.filter((t) => t.kind === kind).length + 1;
  const base = command ? "claude" : kind === "remote" ? (conn?.label ?? "remote") : "local";
  const title = opts.title ?? `${base}${n > 1 && !command ? ` (${n})` : ""}`;
  const tab: TermTab = { id, kind, title, exited: false, place, ...(opts.session && { session: opts.session }) };
  const { cols, rows } = terminals.create(id, (unexpected) => (unexpected ? markExited(id) : closeExited(id)));
  set((s) => ({ terms: [...s.terms, tab], ...showTerm(id, place) }));
  try {
    await Term.Open({
      id,
      kind,
      connId: kind === "remote" ? conn!.id : "",
      // The open folder, if it's on the machine this terminal runs on.
      cwd: kind === "remote" || isLocal(get().conn) ? (root ?? "") : "",
      cols,
      rows,
      command: command ?? "",
    });
    terminals.started(id);
    terminals.focus(id);
  } catch (e) {
    terminals.writeln(id, `\r\n\x1b[31mFailed to start terminal: ${errMsg(e)}\x1b[0m`);
    markExited(id);
  }
}

/** Closes the tab of a shell that ended by itself, without taking focus from where the user is. */
function closeExited(id: string) {
  const focused = terminals.hasFocus(id) ? null : document.activeElement;
  closeTerminal(id);
  if (!(focused instanceof HTMLElement) || focused === document.body) return;
  // The tab shown in its place focuses itself on the next frame, so restore after that.
  requestAnimationFrame(() => requestAnimationFrame(() => focused.focus()));
}

/** Keeps the tab open, so its output shows why the shell ended. */
function markExited(id: string) {
  set((s) => ({ terms: s.terms.map((t) => (t.id === id ? { ...t, exited: true } : t)) }));
}

export function closeTerminal(id: string) {
  void Term.Close(id).catch(() => {});
  terminals.dispose(id);
  set((s) => withTerms(s, s.terms.filter((t) => t.id !== id)));
}

/** Replaces the terminal list, keeping the current tab of both areas valid. */
function withTerms(s: State, terms: TermTab[]) {
  const ids = (list: TermTab[]) => inPlace(list, "panel").map((t) => t.id);
  return {
    terms,
    active: nextTab(mainTabs(s), mainTabs({ ...s, terms }), s.active),
    activeTerm: nextTab(ids(s.terms), ids(terms), s.activeTerm),
    terminalOpen: ids(terms).length > 0 && s.terminalOpen,
  };
}

/** Moves a terminal tab between the panel and the main area. Its shell keeps running. */
export function moveTerminal(id: string, place: TermPlace) {
  set((s) => {
    const tab = s.terms.find((t) => t.id === id);
    if (!tab || tab.place === place) return { draggingTerm: null };
    // The moved tab goes last in its new area and becomes the current one there.
    const next = withTerms(s, [...s.terms.filter((t) => t.id !== id), { ...tab, place }]);
    return { ...next, ...showTerm(id, place), draggingTerm: null };
  });
}

/** Closes the current tab of the main area. */
export function closeActiveTab() {
  const { active, terms } = get();
  if (!active) return;
  const term = terms.find((t) => termKey(t.id) === active);
  if (term) closeTerminal(term.id);
  else if (isPage(active)) closePage(active);
  else if (isBlank(active)) closeBlank(active);
  else if (get().diffs.some((d) => d.key === active)) closeDiff(active);
  else void closeFile(active);
}

// ---------- diffs ----------

/** Shows how a file changed, in a tab of the main area. */
export function openDiff(diff: Omit<DiffTab, "key">) {
  const key = diffKey(diffSource(diff), diff.file.path);
  set((s) => ({ diffs: s.diffs.some((d) => d.key === key) ? s.diffs : [...s.diffs, { ...diff, key }], active: key }));
}

export function closeDiff(key: string) {
  diffs.dispose(key);
  set((s) => {
    const left = s.diffs.filter((d) => d.key !== key);
    return { diffs: left, active: nextTab(mainTabs(s), mainTabs({ ...s, diffs: left }), s.active) };
  });
}

// ---------- the app's pages ----------

/** Shows a page's tab, opening it if it isn't open yet. */
export function openPage(page: Page) {
  set((s) => ({ pages: s.pages.includes(page) ? s.pages : [...s.pages, page], active: page }));
}

export function closePage(page: Page) {
  set((s) => {
    const pages = s.pages.filter((p) => p !== page);
    return { pages, active: nextTab(mainTabs(s), mainTabs({ ...s, pages }), s.active) };
  });
}

// ---------- blank tabs ----------

/** Opens a blank tab, which offers what to open in it, while a folder is open. */
export function openBlank() {
  if (!hasWorkspace(get())) return;
  const key = blankKey(uid());
  set((s) => ({ blanks: [...s.blanks, key], active: key }));
}

export function closeBlank(key: string) {
  set((s) => {
    const blanks = s.blanks.filter((k) => k !== key);
    return { blanks, active: nextTab(mainTabs(s), mainTabs({ ...s, blanks }), s.active) };
  });
}

/** What a blank tab, or the main area with no tabs, offers to open. */
export type NewSession = "shell" | "claude";

/** Opens a terminal in the main area, where new terminals run: a shell, or Claude Code. */
export function openInMain(what: NewSession) {
  return newTerminal(defaultTermKind(), what === "claude" ? "claude" : undefined, "editor");
}

/** Replaces a blank tab with a terminal in the main area (see openInMain). */
export function openFromBlank(key: string, what: NewSession) {
  set((s) => ({ blanks: s.blanks.filter((k) => k !== key) }));
  return openInMain(what);
}

/** Opens Claude Code in a new terminal: on the remote host when connected, else locally. */
export function openClaude(place: TermPlace = "panel") {
  return newTerminal(defaultTermKind(), "claude", place);
}

/** Whether a terminal tab runs Claude Code. */
export const isClaudeTab = (t: TermTab) => !!t.session || t.title.startsWith("claude");

/**
 * Continues a Claude Code session of the open folder in a tab of the main area, or shows the
 * tab already running it. It runs where the session was listed from: the remote host when connected.
 */
export function resumeClaude(session: Pick<ClaudeSession, "id" | "title">) {
  const open = get().terms.find((t) => t.session === session.id && !t.exited);
  if (open) {
    set(showTerm(open.id, open.place));
    terminals.focus(open.id);
    return Promise.resolve();
  }
  return newTerminal(defaultTermKind(), `claude --resume ${session.id}`, "editor", { title: session.title, session: session.id });
}

/** Running tabs of Claude Code where the open folder is: all of them, or those resuming `session`. */
const claudeTabs = (session?: string) =>
  get().terms.filter((t) => !t.exited && t.kind === defaultTermKind() && (session ? t.session === session : isClaudeTab(t)));

/**
 * Deletes a Claude Code session of the open folder, once the user agrees; a tab running it is
 * closed first, so it doesn't write the session again. Resolves to whether it was deleted.
 */
export async function removeClaudeSession(session: Pick<ClaudeSession, "id" | "title">): Promise<boolean> {
  const { conn, root } = get();
  if (!conn || !root) return false;
  const tabs = claudeTabs(session.id);
  const choice = await confirmDialog(
    "Remove Claude session?",
    `“${session.title}” is deleted and can't be resumed any more.${tabs.length ? " Its tab is closed." : ""}`,
    [
      { id: "remove", label: "Remove", danger: true },
      { id: "cancel", label: "Cancel", primary: true },
    ],
  );
  if (choice !== "remove") return false;
  for (const t of tabs) closeTerminal(t.id);
  try {
    await FS.DeleteClaudeSession(conn.id, root, session.id);
    return true;
  } catch (e) {
    toast(`Cannot remove the session: ${errMsg(e)}`, true);
    return false;
  }
}

/** Deletes every Claude Code session of the open folder, once the user agrees, closing Claude tabs first. */
export async function removeAllClaudeSessions(): Promise<boolean> {
  const { conn, root } = get();
  if (!conn || !root) return false;
  const tabs = claudeTabs();
  const choice = await confirmDialog(
    "Remove all Claude sessions?",
    `Every Claude session of ${basename(root)} is deleted and can't be resumed any more.${
      tabs.length ? ` ${tabs.length === 1 ? "The open Claude tab is" : `The ${tabs.length} open Claude tabs are`} closed.` : ""
    }`,
    [
      { id: "remove", label: "Remove All", danger: true },
      { id: "cancel", label: "Cancel", primary: true },
    ],
  );
  if (choice !== "remove") return false;
  for (const t of tabs) closeTerminal(t.id);
  try {
    const n = await FS.DeleteClaudeSessions(conn.id, root);
    toast(`Removed ${n} Claude session${n === 1 ? "" : "s"}.`);
  } catch (e) {
    toast(`Cannot remove all sessions: ${errMsg(e)}`, true);
  }
  // Some may be gone even when others failed.
  return true;
}
