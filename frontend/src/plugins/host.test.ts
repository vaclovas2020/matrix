import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { Plugins, type Plugin } from "../api";
import { PLUGINS_KEY, useApp } from "../store";
import { emit } from "../test/wails-runtime";
import type { MatrixPluginAPI, PluginModule } from "./api";
import { builtins, isRunning, loader, moduleURL, startPlugins, stopPlugins, syncPlugins, usePlugins } from "./host";
import { useContributions } from "./registry";

vi.mock("../terminals");

const plugin = (id: string, over: Partial<Plugin> = {}): Plugin => ({
  id,
  name: id,
  version: "1.0.0",
  description: "",
  author: "",
  main: "index.js",
  minMatrixVersion: "",
  builtin: false,
  enabled: true,
  error: "",
  ...over,
});

const claude = plugin("claude-code", { name: "Claude Code", version: "", main: "", builtin: true });

/** A module that adds a status-bar item named after the plugin, and counts how often it is undone. */
function moduleFor(id: string) {
  const undo = vi.fn<() => void>();
  const mod: PluginModule = {
    activate(api: MatrixPluginAPI) {
      api.statusBar.registerItem({ id, label: id, run: () => {} });
      return undo;
    },
  };
  return { mod, undo };
}

const items = () => useContributions.getState().statusItems.map((i) => i.id);
const load = vi.spyOn(loader, "load");

beforeEach(() => {
  load.mockReset();
  useApp.setState(useApp.getInitialState(), true);
});

afterEach(() => stopPlugins());

it("loads the built-in plugins and the installed ones that are enabled", async () => {
  const lazy = moduleFor("lazygit");
  load.mockResolvedValue(lazy.mod);
  vi.mocked(Plugins.List).mockResolvedValue([claude, plugin("lazygit"), plugin("off", { enabled: false }), plugin("broken", { error: "bad" })]);
  await startPlugins();
  expect(load).toHaveBeenCalledExactlyOnceWith("/_matrix/plugins/lazygit/index.js?v=1.0.0");
  expect(items()).toEqual(["claude", "lazygit"]);
  expect(useContributions.getState().sidebarViews.map((v) => v.id)).toEqual(["claude"]);
  expect(usePlugins.getState()).toMatchObject({ list: [claude, plugin("lazygit"), plugin("off", { enabled: false }), plugin("broken", { error: "bad" })], errors: {} });
  expect(isRunning("off")).toBe(false);
});

it("unloads a plugin that is disabled or uninstalled in any window, and loads a new version", async () => {
  const v1 = moduleFor("x");
  const v2 = moduleFor("x");
  load.mockResolvedValueOnce(v1.mod).mockResolvedValueOnce(v2.mod);
  vi.mocked(Plugins.List).mockResolvedValue([claude, plugin("x")]);
  await startPlugins();
  expect(items()).toEqual(["claude", "x"]);

  vi.mocked(Plugins.List).mockResolvedValue([plugin("claude-code", { ...claude, enabled: false }), plugin("x", { version: "1.1.0" })]);
  await emit("plugins:changed");
  await syncPlugins();
  expect(v1.undo).toHaveBeenCalledOnce();
  expect(load).toHaveBeenLastCalledWith("/_matrix/plugins/x/index.js?v=1.1.0");
  expect(items()).toEqual(["x"]);

  vi.mocked(Plugins.List).mockResolvedValue(null);
  await syncPlugins();
  expect(v2.undo).toHaveBeenCalledOnce();
  expect(items()).toEqual([]);
  expect(usePlugins.getState().list).toEqual([]);
});

it("keeps a plugin that fails to itself, and says why", async () => {
  const good = moduleFor("good");
  load.mockImplementation(async (url) => {
    if (url.includes("throws")) throw new Error("Failed to fetch module");
    if (url.includes("noexport")) return {} as PluginModule;
    if (url.includes("halfway"))
      return {
        activate(api) {
          api.statusBar.registerItem({ id: "halfway", label: "H", run: () => {} });
          throw new Error("boom");
        },
      };
    return good.mod;
  });
  vi.spyOn(console, "error").mockImplementation(() => {});
  vi.mocked(Plugins.List).mockResolvedValue([plugin("throws"), plugin("noexport"), plugin("halfway"), plugin("good"), plugin("ghost", { builtin: true })]);
  await syncPlugins();
  expect(items()).toEqual(["good"]);
  expect(usePlugins.getState().errors).toEqual({
    throws: "Failed to fetch module",
    noexport: "Its module exports no activate function.",
    halfway: "boom",
    ghost: "It isn't part of this build of Matrix.",
  });
  expect(isRunning("halfway")).toBe(false);

  // Disabled, its error goes; enabled again and working, too.
  load.mockResolvedValue(moduleFor("throws").mod);
  vi.mocked(Plugins.List).mockResolvedValue([plugin("throws"), plugin("good"), plugin("halfway", { enabled: false })]);
  await syncPlugins();
  expect(usePlugins.getState().errors).toEqual({});
});

it("goes on stopping a plugin when part of it fails to stop", async () => {
  const mod: PluginModule = {
    activate(api) {
      api.statusBar.registerItem({ id: "a", label: "A", run: () => {} });
      return () => {
        throw new Error("stuck");
      };
    },
  };
  load.mockResolvedValue(mod);
  const error = vi.spyOn(console, "error").mockImplementation(() => {});
  vi.mocked(Plugins.List).mockResolvedValue([plugin("a")]);
  await syncPlugins();
  vi.mocked(Plugins.List).mockResolvedValue([]);
  await syncPlugins();
  expect(items()).toEqual([]);
  expect(error).toHaveBeenCalledWith("Plugin a failed to stop:", expect.any(Error));
});

it("keeps what runs when the plugins can't be listed", async () => {
  vi.mocked(Plugins.List).mockResolvedValue([claude]);
  await syncPlugins();
  vi.spyOn(console, "error").mockImplementation(() => {});
  vi.mocked(Plugins.List).mockRejectedValue(new Error("gone"));
  await syncPlugins();
  expect(items()).toEqual(["claude"]);
});

it("opens the Plugins page from the menu", async () => {
  vi.mocked(Plugins.List).mockResolvedValue([]);
  await startPlugins();
  await emit("menu:plugins");
  expect(useApp.getState()).toMatchObject({ pages: [PLUGINS_KEY], active: PLUGINS_KEY });
});

it("says which plugins were updated in the background", async () => {
  vi.mocked(Plugins.List).mockResolvedValue([]);
  await startPlugins();
  await emit("plugins:updated", null);
  await emit("plugins:updated", []);
  expect(useApp.getState().toast).toBeNull();
  await emit("plugins:updated", ["Lazygit 1.1.0", "Aider 2.0.0"]);
  expect(useApp.getState().toast).toMatchObject({ text: "Updated Lazygit 1.1.0, Aider 2.0.0." });
});

it("builds module URLs that stay in the plugin's folder", () => {
  expect(moduleURL({ id: "x", main: "dist/a b.mjs", version: "1.0.0+1" })).toBe("/_matrix/plugins/x/dist/a%20b.mjs?v=1.0.0%2B1");
  expect(Object.keys(builtins)).toEqual(["claude-code", "codex", "devin", "grok", "go", "typescript", "resource-monitor"]);
});

it("imports modules by URL", async () => {
  load.mockRestore();
  await expect(loader.load("data:text/javascript,export function activate() {}")).resolves.toHaveProperty("activate");
});
