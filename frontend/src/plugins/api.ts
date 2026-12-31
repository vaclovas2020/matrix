// The API a plugin's activate() is handed. Installed plugins get nothing else from the app,
// as they are loaded from their own folder: they use the app's React through it, so their
// components and hooks work in the app's tree. docs/plugins.md describes it for authors.
import * as React from "react";
import { FS, Shell, type Entry, type ExecResult, type FileContent } from "../api";
import { Button, Icon, IconButton, SectionHeader } from "../components/ui";
import {
  closePage,
  closeTerminal,
  confirmDialog,
  defaultTermKind,
  newTerminal,
  openPage,
  pageKey,
  remoteConn,
  showTerminal,
  toast,
  useApp,
  type DialogButton,
  type TermPlace,
  type TermTab,
} from "../store";
import type { ServerSpec } from "../lsp/client";
import { registerServer } from "../lsp/servers";
import { registerLanguage, type LanguageSpec } from "./languages";
import {
  contribute,
  useContributions,
  type ButtonContribution,
  type PageContribution,
  type SessionOptionContribution,
  type SidebarViewContribution,
  type Workspace,
} from "./registry";

/** Takes away what a register* call added. */
export type Disposer = () => void;

/** What a plugin's module exports. activate may return a function that undoes what it did. */
export interface PluginModule {
  activate(api: MatrixPluginAPI): void | Disposer | Promise<void | Disposer>;
}

export interface OpenTerminal {
  /** Typed into the shell once it starts; a plain shell without one. */
  command?: string;
  title?: string;
  /** The bottom panel, or the main area next to the file tabs. The panel by default. */
  place?: TermPlace;
  /** The tab's icon: a built-in icon's name or an SVG path. */
  icon?: string;
  /** For the plugin to know its terminals again, e.g. in useTerminals(). */
  tag?: string;
  /** What the terminal resumes, such as a session's id. */
  session?: string;
}

export interface ExecOptions {
  /** The folder it runs in: the workspace's folder by default, else the home folder. */
  cwd?: string;
  /** Its input. */
  stdin?: string;
  /** Milliseconds before it is stopped: a minute by default, at most ten. */
  timeout?: number;
}

export interface MatrixPluginAPI {
  /** Goes up when the API changes in a way older plugins may notice. */
  apiVersion: 1;
  /** The id of the plugin this API was made for. */
  pluginId: string;
  /** The app's own React. */
  React: typeof React;
  ui: { Icon: typeof Icon; Button: typeof Button; IconButton: typeof IconButton; SectionHeader: typeof SectionHeader };
  /** Hook: the open workspace; the component renders again when it changes. */
  useWorkspace(): Workspace;
  /** The workspace now, outside a component. */
  workspace(): Workspace;
  /** Hook: the open terminals. */
  useTerminals(): TermTab[];
  sidebar: { registerView(view: SidebarViewContribution): Disposer };
  statusBar: { registerItem(item: ButtonContribution): Disposer };
  terminalPanel: { registerButton(button: ButtonContribution): Disposer };
  sessions: { registerOption(option: SessionOptionContribution): Disposer };
  /** Tabs of the main area with pages of the plugin's own. */
  pages: {
    /** Adds a page. It shows once it is opened; its tab closes when the page is taken away. */
    register(page: PageContribution): Disposer;
    /** Shows a page this plugin registered, opening its tab if it isn't open yet. */
    open(id: string): void;
    /** Closes a page's tab, if it is open. */
    close(id: string): void;
  };
  languages: {
    /** Puts files in a language, by extension or name (see docs/plugins.md). */
    register(language: LanguageSpec): Disposer;
    /** Adds a language server, which Matrix runs where the workspace is. */
    registerServer(server: ServerSpec): Disposer;
  };
  terminals: {
    /** Opens a terminal where the workspace is: on the SSH host when connected, else on this Mac. */
    open(opts?: OpenTerminal): Promise<void>;
    /** Makes a terminal the current tab and focuses it. */
    show(id: string): void;
    close(id: string): void;
    list(): TermTab[];
  };
  /** Files of the open workspace's machine. Fails when nothing is connected. */
  fs: { listDir(dir: string): Promise<Entry[]>; readFile(path: string): Promise<FileContent> };
  /**
   * Runs a command where the workspace is, through the login shell there, and resolves to its
   * exit status and output. A command that fails resolves too (127: not found); it rejects
   * when nothing is connected, it can't be started, or it runs too long.
   */
  exec(command: string, args?: string[], opts?: ExecOptions): Promise<ExecResult>;
  toast(text: string, error?: boolean): void;
  /**
   * Asks with the given buttons, and `detail` below the message in a box of its own, such as a
   * command; resolves to the id of the one picked, or null.
   */
  confirm(title: string, message: string, buttons: DialogButton[], detail?: string): Promise<string | null>;
}

const workspaceOf = (s: ReturnType<typeof useApp.getState>): Workspace => {
  const remote = remoteConn(s);
  return { connId: s.conn?.id ?? null, root: s.root, remote: !!remote, where: remote ? remote.label : "this Mac" };
};

/** Hook: the open workspace, as plugins see it. */
export function useWorkspace(): Workspace {
  const connId = useApp((s) => s.conn?.id ?? null);
  const root = useApp((s) => s.root);
  const where = useApp((s) => remoteConn(s)?.label ?? null);
  return React.useMemo(() => ({ connId, root, remote: where !== null, where: where ?? "this Mac" }), [connId, root, where]);
}

function connId(): string {
  const id = useApp.getState().conn?.id;
  if (!id) throw new Error("Not connected");
  return id;
}

/** The API for one plugin. Whatever it registers is also added to `disposers`. */
export function createAPI(pluginId: string, disposers: Disposer[]): MatrixPluginAPI {
  const track = (d: Disposer) => {
    let done = false;
    const once = () => {
      if (done) return;
      done = true;
      d();
    };
    disposers.push(once);
    return once;
  };
  const ownsPage = (id: string) => useContributions.getState().pages.some((p) => p.id === id && p.plugin === pluginId);
  return {
    apiVersion: 1,
    pluginId,
    React,
    ui: { Icon, Button, IconButton, SectionHeader },
    useWorkspace,
    workspace: () => workspaceOf(useApp.getState()),
    useTerminals: () => useApp((s) => s.terms),
    sidebar: { registerView: (v) => track(contribute("sidebarViews", pluginId, v)) },
    statusBar: { registerItem: (i) => track(contribute("statusItems", pluginId, i)) },
    terminalPanel: { registerButton: (b) => track(contribute("terminalButtons", pluginId, b)) },
    sessions: { registerOption: (o) => track(contribute("sessionOptions", pluginId, o)) },
    pages: {
      register: (p) => track(contribute("pages", pluginId, p)),
      open: (id) => {
        if (!ownsPage(id)) throw new Error(`There is no page "${id}"`);
        openPage(pageKey(id));
      },
      close: (id) => {
        if (ownsPage(id)) closePage(pageKey(id));
      },
    },
    languages: {
      register: (language) => track(registerLanguage(language)),
      registerServer: (server) => track(registerServer(pluginId, server)),
    },
    terminals: {
      open: ({ command, place, ...opts } = {}) => newTerminal(defaultTermKind(), command || undefined, place ?? "panel", opts),
      show: showTerminal,
      close: closeTerminal,
      list: () => useApp.getState().terms,
    },
    fs: {
      listDir: async (dir) => (await FS.ListDir(connId(), dir)) ?? [],
      readFile: async (path) => FS.ReadFile(connId(), path),
    },
    exec: async (command, args = [], { cwd, stdin = "", timeout = 0 } = {}) =>
      Shell.Run(connId(), { command, args, dir: cwd ?? useApp.getState().root ?? "", stdin, timeoutMs: timeout }),
    toast,
    confirm: confirmDialog,
  };
}
