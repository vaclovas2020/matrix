// What the running plugins added to the app: sidebar views, status-bar items, buttons of the
// terminal panel, options for a new session and pages of the main area. Components show what
// is registered here; a plugin's additions go when it is disabled.
import type { ReactNode } from "react";
import { create } from "zustand";

/** A built-in icon's name (see ui.tsx), or an SVG path drawn in a 16×16 box. */
export type IconSpec = string;

/** The open workspace, as plugins see it. */
export interface Workspace {
  /** The connection: "local" for this Mac, else an SSH connection's id; null when there is none. */
  connId: string | null;
  /** The open folder, or null. */
  root: string | null;
  /** Whether the workspace is on an SSH host, so new terminals run there. */
  remote: boolean;
  /** Where new terminals run, for labels: the host's label, or "this Mac". */
  where: string;
}

/** Text that may depend on the workspace, such as a tooltip naming where something runs. */
export type Label = string | ((ws: Workspace) => string);

export interface SidebarViewContribution {
  /** Also the view's key in a workspace's saved layout. */
  id: string;
  title: string;
  icon: IconSpec;
  /** What the sidebar shows while the view is selected. */
  render: () => ReactNode;
}

export interface ButtonContribution {
  id: string;
  label: string;
  title?: Label;
  icon?: IconSpec;
  /** Tailwind classes for the icon, e.g. its colour. */
  iconClass?: string;
  /** What the button shows in place of the label, for text that changes, such as a number. */
  render?: () => ReactNode;
  run: () => unknown;
}

/** A tab of the main area with a page of the plugin's own. */
export interface PageContribution {
  id: string;
  /** The tab's title. */
  title: string;
  /** The tab's icon; a plain page's without one. */
  icon?: IconSpec;
  /** Whether the bar at the left edge has a button that opens the page, with its icon. */
  activityBar?: boolean;
  /** What the main area shows while the tab is the current one. */
  render: () => ReactNode;
}

export interface SessionOptionContribution {
  id: string;
  label: string;
  /** The line below the label, e.g. "Claude Code on me@box". */
  detail?: Label;
  icon?: IconSpec;
  iconClass?: string;
  /** Opens the session in a tab of the main area. */
  run: () => unknown;
}

/** What one plugin added, with the plugin's id. */
type Owned<T> = T & { plugin: string };

interface Contributions {
  sidebarViews: Owned<SidebarViewContribution>[];
  statusItems: Owned<ButtonContribution>[];
  terminalButtons: Owned<ButtonContribution>[];
  sessionOptions: Owned<SessionOptionContribution>[];
  pages: Owned<PageContribution>[];
}

export type ContributionKind = keyof Contributions;

export const useContributions = create<Contributions>(() => ({
  sidebarViews: [],
  statusItems: [],
  terminalButtons: [],
  sessionOptions: [],
  pages: [],
}));

/** The sidebar views that are always there, before those of plugins. */
export const CORE_VIEWS = ["files", "git"];

/**
 * Adds what a plugin contributes. Ids are unique in each kind: a second one with the same
 * id fails. Returns what takes it away again.
 */
export function contribute<K extends ContributionKind>(kind: K, plugin: string, item: Omit<Contributions[K][number], "plugin">): () => void {
  const list = useContributions.getState()[kind];
  if (list.some((c) => c.id === item.id) || (kind === "sidebarViews" && CORE_VIEWS.includes(item.id)))
    throw new Error(`Something else already uses the id "${item.id}"`);
  const owned = { ...item, plugin } as Contributions[K][number];
  useContributions.setState({ [kind]: [...list, owned] } as Partial<Contributions>);
  return () => {
    useContributions.setState((s) => ({ [kind]: (s[kind] as Owned<unknown>[]).filter((c) => c !== owned) }) as Partial<Contributions>);
  };
}

/** Takes away everything a plugin added. */
export function removeContributions(plugin: string) {
  useContributions.setState((s) => ({
    sidebarViews: s.sidebarViews.filter((c) => c.plugin !== plugin),
    statusItems: s.statusItems.filter((c) => c.plugin !== plugin),
    terminalButtons: s.terminalButtons.filter((c) => c.plugin !== plugin),
    sessionOptions: s.sessionOptions.filter((c) => c.plugin !== plugin),
    pages: s.pages.filter((c) => c.plugin !== plugin),
  }));
}

/** Text of a Label for the workspace. */
export const labelText = (l: Label | undefined, ws: Workspace) => (typeof l === "function" ? l(ws) : (l ?? ""));

/** The view the sidebar shows: the one picked, if it is still there, else the files. */
export function shownView(view: string, views: { id: string }[]) {
  return CORE_VIEWS.includes(view) || views.some((v) => v.id === view) ? view : "files";
}
