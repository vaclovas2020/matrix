// Loads the enabled plugins into this window and unloads those that are disabled or
// uninstalled, whenever any window changes them.
import { Events } from "@wailsio/runtime";
import { create } from "zustand";
import { AppEvents, Plugins, errMsg, type Plugin } from "../api";
import { createAPI, type Disposer, type PluginModule } from "./api";
import claudeCode from "./claude-code";
import codex from "./codex";
import devin from "./devin";
import go from "./go";
import grok from "./grok";
import resourceMonitor from "./resource-monitor";
import typescript from "./typescript";
import { removeContributions } from "./registry";
import { PLUGINS_KEY, openPage, toast } from "../store";

/** The plugins that are part of the app, by id; Go lists them as built-in. */
export const builtins: Record<string, PluginModule> = {
  "claude-code": claudeCode,
  codex,
  devin,
  grok,
  go,
  typescript,
  "resource-monitor": resourceMonitor,
};

/** Where a window loads an installed plugin's module from (see plugins.AssetPath in Go). */
export const moduleURL = (p: Pick<Plugin, "id" | "main" | "version">) =>
  `/_matrix/plugins/${encodeURIComponent(p.id)}/${p.main.split("/").map(encodeURIComponent).join("/")}?v=${encodeURIComponent(p.version)}`;

/** Imports a module by URL; tests replace it. */
export const loader = {
  load: (url: string): Promise<PluginModule> => import(/* @vite-ignore */ url) as Promise<PluginModule>,
};

interface PluginsState {
  /** What Go lists, built-in plugins first; null until the first listing. */
  list: Plugin[] | null;
  /** Why a plugin failed to load in this window, by id. */
  errors: Record<string, string>;
}

export const usePlugins = create<PluginsState>(() => ({ list: null, errors: {} }));

/** The plugins running in this window, with the version that runs and what undoes them. */
const running = new Map<string, { version: string; dispose: () => void }>();

/** Whether a plugin is running in this window. */
export const isRunning = (id: string) => running.has(id);

const setError = (id: string, error: string | null) =>
  usePlugins.setState((s) => {
    const errors = { ...s.errors };
    if (error === null) delete errors[id];
    else errors[id] = error;
    return { errors };
  });

async function activate(p: Plugin) {
  const disposers: Disposer[] = [];
  const dispose = () => {
    for (const d of disposers.splice(0).reverse()) {
      try {
        d();
      } catch (e) {
        console.error(`Plugin ${p.id} failed to stop:`, e);
      }
    }
    removeContributions(p.id);
  };
  running.set(p.id, { version: p.version, dispose });
  try {
    const mod = p.builtin ? builtins[p.id] : await loader.load(moduleURL(p));
    if (typeof mod?.activate !== "function") throw new Error(p.builtin ? "It isn't part of this build of Matrix." : "Its module exports no activate function.");
    const undo = await mod.activate(createAPI(p.id, disposers));
    if (typeof undo === "function") disposers.push(undo);
    setError(p.id, null);
  } catch (e) {
    dispose();
    running.delete(p.id);
    setError(p.id, errMsg(e));
    console.error(`Plugin ${p.id} failed to start:`, e);
  }
}

function deactivate(id: string) {
  running.get(id)?.dispose();
  running.delete(id);
}

async function sync() {
  let list: Plugin[];
  try {
    list = (await Plugins.List()) ?? [];
  } catch (e) {
    console.error("Plugins can't be listed:", e);
    return;
  }
  usePlugins.setState({ list });
  const wanted = new Map(list.filter((p) => p.enabled && !p.error).map((p) => [p.id, p]));
  for (const [id, r] of running) {
    const p = wanted.get(id);
    // A new version replaces the old one.
    if (!p || p.version !== r.version) deactivate(id);
  }
  for (const id of Object.keys(usePlugins.getState().errors)) if (!wanted.has(id)) setError(id, null);
  for (const p of wanted.values()) if (!running.has(p.id)) await activate(p);
}

let queue: Promise<void> = Promise.resolve();

/** Brings the running plugins in line with what is installed and enabled. Calls run one after another. */
export function syncPlugins(): Promise<void> {
  queue = queue.then(sync);
  return queue;
}

/** Stops every plugin; for tests. */
export function stopPlugins() {
  // Deleting the entry being visited is fine for a Map.
  for (const id of running.keys()) deactivate(id);
  usePlugins.setState({ list: null, errors: {} });
}

let started = false;

/** Loads the plugins, and follows changes any window makes to them. */
export function startPlugins() {
  if (!started) {
    started = true;
    Events.On(AppEvents.PluginsChanged, () => void syncPlugins());
    // Plugins updated from the marketplace in the background.
    Events.On(AppEvents.PluginsUpdated, (ev) => {
      const names = ev.data ?? [];
      if (names.length) toast(`Updated ${names.join(", ")}.`);
    });
    // Matrix › Plugins…
    Events.On(AppEvents.MenuPlugins, () => openPage(PLUGINS_KEY));
  }
  return syncPlugins();
}
