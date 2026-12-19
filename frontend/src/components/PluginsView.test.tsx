import { act, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Plugins, type Plugin, type PluginListing } from "../api";
import { loader, stopPlugins, syncPlugins, usePlugins } from "../plugins/host";
import { emit } from "../test/wails-runtime";
import { useApp } from "../store";
import { PluginsView } from "./PluginsView";

vi.mock("../terminals");

const plugin = (id: string, over: Partial<Plugin> = {}): Plugin => ({
  id,
  name: id[0].toUpperCase() + id.slice(1),
  version: "1.0.0",
  description: `What ${id} does`,
  author: "Ada",
  main: "index.js",
  minMatrixVersion: "",
  builtin: false,
  enabled: true,
  error: "",
  ...over,
});

const claude = plugin("claude-code", { name: "Claude Code", version: "", main: "", builtin: true, author: "Matrix" });

const listing = (id: string, version = "1.0.0", newer = false): PluginListing => ({
  id,
  name: id[0].toUpperCase() + id.slice(1),
  version,
  description: "",
  author: "",
  download: `files/${id}.zip`,
  sha256: "",
  installed: "",
  newer,
});

/** Answers the dialog that is open with the button labelled `label`, or dismisses it. */
async function answer(label: string | null) {
  const dialog = await vi.waitUntil(() => useApp.getState().dialog);
  await act(async () => {
    if (dialog.kind !== "confirm") throw new Error("not a confirm dialog");
    dialog.resolve(label === null ? null : dialog.buttons.find((b) => b.label === label)!.id);
  });
  return dialog;
}

const row = (name: string) => screen.getByText(name, { selector: "span" }).closest("li")!;

let installed: Plugin[];

beforeEach(async () => {
  useApp.setState(useApp.getInitialState(), true);
  installed = [claude, plugin("lazygit")];
  vi.mocked(Plugins.List).mockImplementation((async () => installed) as unknown as typeof Plugins.List);
  vi.mocked(Plugins.Catalogue).mockRejectedValue(new Error("the marketplace can't be reached: no such host"));
  vi.spyOn(console, "error").mockImplementation(() => {});
  // Installed plugins have no module in tests. Failing at once, rather than trying a real
  // import, keeps each sync quick on slow machines.
  vi.spyOn(loader, "load").mockRejectedValue(new Error("no module in tests"));
  await syncPlugins();
});

afterEach(() => stopPlugins());

describe("installed plugins", () => {
  it("are listed with the built-in ones first, which can't be uninstalled", async () => {
    render(<PluginsView />);
    const installedSection = within(screen.getByRole("region", { name: "Installed" }));
    const rows = installedSection.getAllByRole("listitem");
    expect(rows.map((r) => r.querySelector("span")!.textContent)).toEqual(["Claude Code", "Lazygit"]);
    expect(within(rows[0]).getByText("Built-in")).toBeInTheDocument();
    expect(within(rows[0]).queryByRole("button", { name: "Uninstall" })).not.toBeInTheDocument();
    expect(within(rows[1]).getByText("1.0.0")).toBeInTheDocument();
    expect(within(rows[1]).getByText("What lazygit does")).toBeInTheDocument();
    expect(within(rows[1]).getByRole("button", { name: "Uninstall" })).toBeInTheDocument();
    // Lazygit has no module to load in tests, which shows as its error.
    expect(await within(rows[1]).findByText("no module in tests", { selector: "p.text-danger" })).toBeInTheDocument();
  });

  it("say they are loading until listed", () => {
    usePlugins.setState({ list: null });
    render(<PluginsView />);
    expect(within(screen.getByRole("region", { name: "Installed" })).getByText("Loading…")).toBeInTheDocument();
  });

  it("are disabled and enabled in every window", async () => {
    vi.mocked(Plugins.SetEnabled).mockImplementation((async (id: string, on: boolean) => {
      installed = installed.map((p) => (p.id === id ? { ...p, enabled: on } : p));
    }) as unknown as typeof Plugins.SetEnabled);
    render(<PluginsView />);
    const toggle = screen.getByRole("switch", { name: "Enable Claude Code" });
    expect(toggle).toBeChecked();
    await userEvent.click(toggle);
    expect(Plugins.SetEnabled).toHaveBeenCalledWith("claude-code", false);
    await waitFor(() => expect(toggle).not.toBeChecked());
    expect(within(row("Claude Code")).getByText("Disabled")).toBeInTheDocument();
    await userEvent.click(toggle);
    await waitFor(() => expect(toggle).toBeChecked());
  });

  it("say when they can't be enabled", async () => {
    vi.mocked(Plugins.SetEnabled).mockRejectedValue(new Error("read-only"));
    render(<PluginsView />);
    await userEvent.click(screen.getByRole("switch", { name: "Enable Lazygit" }));
    expect(useApp.getState().toast).toMatchObject({ text: "Cannot disable Lazygit: read-only", error: true });
  });

  it("are uninstalled once the user agrees", async () => {
    vi.mocked(Plugins.Uninstall).mockImplementation((async () => {
      installed = [claude];
    }) as unknown as typeof Plugins.Uninstall);
    render(<PluginsView />);
    const uninstall = within(row("Lazygit")).getByRole("button", { name: "Uninstall" });
    await userEvent.click(uninstall);
    await answer("Cancel");
    expect(Plugins.Uninstall).not.toHaveBeenCalled();

    await userEvent.click(uninstall);
    const dialog = await answer("Uninstall");
    expect(dialog).toMatchObject({ title: "Uninstall Lazygit?" });
    expect(Plugins.Uninstall).toHaveBeenCalledWith("lazygit");
    await waitFor(() => expect(screen.queryByText("Lazygit")).not.toBeInTheDocument());
    expect(useApp.getState().toast?.text).toBe("Uninstalled Lazygit.");
    // The marketplace is asked again, so its buttons say what is installed.
    expect(Plugins.Catalogue).toHaveBeenCalledTimes(2);
  });

  it("say when they can't be uninstalled", async () => {
    vi.mocked(Plugins.Uninstall).mockRejectedValue(new Error("busy"));
    render(<PluginsView />);
    const uninstall = within(row("Lazygit")).getByRole("button", { name: "Uninstall" });
    await userEvent.click(uninstall);
    await answer("Uninstall");
    await waitFor(() => expect(useApp.getState().toast).toMatchObject({ text: "Cannot uninstall Lazygit: busy", error: true }));
    expect(uninstall).toBeEnabled();
  });

  it("show what is wrong with a broken one", () => {
    installed = [claude, plugin("broken", { error: "no plugin.json at the top of the plugin" })];
    usePlugins.setState({ list: installed });
    render(<PluginsView />);
    expect(screen.getByText("no plugin.json at the top of the plugin")).toBeInTheDocument();
  });
});

describe("installing from a file", () => {
  const install = () => userEvent.click(screen.getByRole("button", { name: "Install from File…" }));

  it("asks first, warning about trust", async () => {
    vi.mocked(Plugins.PickFile).mockResolvedValue("/tmp/aider.zip");
    vi.mocked(Plugins.Inspect).mockResolvedValue({ ...plugin("aider"), installed: "" });
    vi.mocked(Plugins.InstallFile).mockImplementation((async () => {
      installed = [...installed, plugin("aider")];
      return plugin("aider");
    }) as unknown as typeof Plugins.InstallFile);
    render(<PluginsView />);
    await install();
    const dialog = await answer("Install");
    expect(dialog).toMatchObject({ title: "Install Aider?", message: expect.stringContaining("Only install plugins from people you trust.") });
    expect(Plugins.Inspect).toHaveBeenCalledWith("/tmp/aider.zip");
    expect(Plugins.InstallFile).toHaveBeenCalledWith("/tmp/aider.zip");
    expect(await screen.findByText("Aider")).toBeInTheDocument();
    expect(useApp.getState().toast?.text).toBe("Installed Aider 1.0.0.");
  });

  it("asks to replace the version installed", async () => {
    vi.mocked(Plugins.PickFile).mockResolvedValue("/tmp/lazygit");
    vi.mocked(Plugins.Inspect).mockResolvedValue({ ...plugin("lazygit", { version: "1.1.0" }), installed: "1.0.0" });
    render(<PluginsView />);
    await install();
    const dialog = await answer(null);
    expect(dialog).toMatchObject({ title: "Replace Lazygit?", message: expect.stringContaining("Replace Lazygit 1.0.0 with 1.1.0?") });
    expect(dialog.kind === "confirm" && dialog.buttons.map((b) => b.label)).toEqual(["Cancel", "Replace"]);
    expect(Plugins.InstallFile).not.toHaveBeenCalled();
  });

  it("does nothing when no file is picked", async () => {
    vi.mocked(Plugins.PickFile).mockResolvedValue("");
    render(<PluginsView />);
    await install();
    expect(Plugins.Inspect).not.toHaveBeenCalled();
    expect(useApp.getState().dialog).toBeNull();
  });

  it("says why a plugin can't be installed", async () => {
    vi.mocked(Plugins.PickFile).mockResolvedValue("/tmp/x.zip");
    vi.mocked(Plugins.Inspect).mockRejectedValue(new Error("no plugin.json at the top of the plugin"));
    render(<PluginsView />);
    await install();
    await waitFor(() =>
      expect(useApp.getState().toast).toMatchObject({ text: "Cannot install the plugin: no plugin.json at the top of the plugin", error: true }),
    );
  });
});

describe("marketplace", () => {
  const market = () => within(screen.getByRole("region", { name: "Marketplace" }));

  it("says when it is unavailable, and tries again", async () => {
    render(<PluginsView />);
    expect(await market().findByText("The marketplace at marketplace.matrixcode.app is unavailable.")).toBeInTheDocument();
    expect(market().getByText(/no such host/)).toBeInTheDocument();
    vi.mocked(Plugins.Catalogue).mockResolvedValue(null);
    await userEvent.click(market().getByRole("button", { name: "Retry" }));
    expect(await market().findByText("The marketplace has no plugins yet.")).toBeInTheDocument();
  });

  it("offers to install, update, or says it is installed", async () => {
    vi.mocked(Plugins.Catalogue).mockResolvedValue([listing("aider"), listing("lazygit", "1.1.0", true), listing("todo"), listing("newest", "0.9.0")]);
    installed = [claude, plugin("lazygit"), plugin("todo"), plugin("newest")];
    await syncPlugins();
    render(<PluginsView />);
    expect(await market().findByText("Aider")).toBeInTheDocument();
    const button = (name: string) => within(market().getByText(name).closest("li")!).getByRole("button");
    expect(button("Aider")).toHaveTextContent("Install");
    expect(button("Lazygit")).toHaveTextContent("Update");
    expect(button("Todo")).toHaveTextContent("Installed");
    expect(button("Todo")).toBeDisabled();
    // The installed version is newer than the listed one.
    expect(button("Newest")).toHaveTextContent("Installed");
    expect(button("Newest")).toBeDisabled();
  });

  it("installs a plugin once the user agrees", async () => {
    vi.mocked(Plugins.Catalogue).mockResolvedValue([listing("aider")]);
    vi.mocked(Plugins.InstallFromMarketplace).mockImplementation((async () => {
      installed = [...installed, plugin("aider")];
      return plugin("aider");
    }) as unknown as typeof Plugins.InstallFromMarketplace);
    render(<PluginsView />);
    await userEvent.click(await market().findByRole("button", { name: "Install" }));
    await answer("Cancel");
    expect(Plugins.InstallFromMarketplace).not.toHaveBeenCalled();
    await userEvent.click(market().getByRole("button", { name: "Install" }));
    await answer("Install");
    expect(Plugins.InstallFromMarketplace).toHaveBeenCalledWith("aider");
    expect(await market().findByRole("button", { name: "Installed" })).toBeDisabled();
    expect(within(screen.getByRole("region", { name: "Installed" })).getByText("Aider")).toBeInTheDocument();
  });

  it("says why a plugin can't be installed from it", async () => {
    vi.mocked(Plugins.Catalogue).mockResolvedValue([listing("aider")]);
    vi.mocked(Plugins.InstallFromMarketplace).mockRejectedValue(new Error("the download doesn't match"));
    render(<PluginsView />);
    await userEvent.click(await market().findByRole("button", { name: "Install" }));
    await answer("Install");
    await waitFor(() => expect(useApp.getState().toast).toMatchObject({ text: "Cannot install Aider: the download doesn't match", error: true }));
    expect(market().getByRole("button", { name: "Install" })).toBeEnabled();
  });

  it("finds plugins by every word of the search, in name, author, description or id", async () => {
    vi.mocked(Plugins.Catalogue).mockResolvedValue([
      { ...listing("aider"), description: "AI pair programming in the terminal", author: "Paul" },
      { ...listing("lazygit"), description: "A terminal UI for git", author: "Jesse" },
      { ...listing("todo-tree"), name: "Todo Tree", author: "Ada" },
    ]);
    render(<PluginsView />);
    const box = await market().findByRole("searchbox", { name: "Search the marketplace" });
    const names = () => market().queryAllByRole("listitem").map((r) => r.querySelector("span")!.textContent);
    expect(names()).toEqual(["Aider", "Lazygit", "Todo Tree"]);
    await userEvent.type(box, "TERMINAL");
    expect(names()).toEqual(["Aider", "Lazygit"]);
    await userEvent.type(box, " git");
    expect(names()).toEqual(["Lazygit"]);
    await userEvent.clear(box);
    await userEvent.type(box, "ada");
    expect(names()).toEqual(["Todo Tree"]);
    await userEvent.clear(box);
    await userEvent.type(box, "todo-tree");
    expect(names()).toEqual(["Todo Tree"]);
    await userEvent.clear(box);
    await userEvent.type(box, "  emacs ");
    expect(names()).toEqual([]);
    expect(market().getByText("No plugins match “emacs”.")).toBeInTheDocument();
    await userEvent.type(box, "{Escape}");
    expect(box).toHaveValue("");
    expect(names()).toEqual(["Aider", "Lazygit", "Todo Tree"]);
  });

  it("has no search while there is nothing to search", async () => {
    vi.mocked(Plugins.Catalogue).mockResolvedValue([]);
    render(<PluginsView />);
    await market().findByText("The marketplace has no plugins yet.");
    expect(market().queryByRole("searchbox")).not.toBeInTheDocument();
  });

  it("refreshes", async () => {
    render(<PluginsView />);
    await market().findByText(/unavailable/);
    vi.mocked(Plugins.Catalogue).mockResolvedValue([listing("aider")]);
    await userEvent.click(market().getByRole("button", { name: "Refresh" }));
    expect(await market().findByText("Aider")).toBeInTheDocument();
  });
});

describe("updates", () => {
  const installedRow = (name: string) => within(within(screen.getByRole("region", { name: "Installed" })).getByText(name).closest("li")!);
  const toggle = () => screen.getByRole("switch", { name: "Update plugins automatically" });

  it("are offered on installed plugins the marketplace has a newer version of", async () => {
    vi.mocked(Plugins.Catalogue).mockResolvedValue([listing("lazygit", "1.1.0", true)]);
    vi.mocked(Plugins.InstallFromMarketplace).mockImplementation((async () => {
      installed = [claude, plugin("lazygit", { version: "1.1.0" })];
      vi.mocked(Plugins.Catalogue).mockResolvedValue([listing("lazygit", "1.1.0")]);
      return plugin("lazygit", { version: "1.1.0" });
    }) as unknown as typeof Plugins.InstallFromMarketplace);
    render(<PluginsView />);
    const update = await installedRow("Lazygit").findByRole("button", { name: "Update to 1.1.0" });
    expect(installedRow("Claude Code").queryByRole("button", { name: /Update/ })).not.toBeInTheDocument();
    await userEvent.click(update);
    expect((await answer("Cancel")).title).toBe("Replace Lazygit?");
    expect(Plugins.InstallFromMarketplace).not.toHaveBeenCalled();
    await userEvent.click(update);
    await answer("Replace");
    expect(Plugins.InstallFromMarketplace).toHaveBeenCalledWith("lazygit");
    await waitFor(() => expect(installedRow("Lazygit").queryByRole("button", { name: /Update to/ })).not.toBeInTheDocument());
    expect(useApp.getState().toast).toMatchObject({ text: "Updated Lazygit 1.1.0." });
  });

  it("say why one fails", async () => {
    vi.mocked(Plugins.Catalogue).mockResolvedValue([listing("lazygit", "1.1.0", true)]);
    vi.mocked(Plugins.InstallFromMarketplace).mockRejectedValue(new Error("offline"));
    render(<PluginsView />);
    await userEvent.click(await installedRow("Lazygit").findByRole("button", { name: "Update to 1.1.0" }));
    await answer("Replace");
    await waitFor(() => expect(useApp.getState().toast).toMatchObject({ text: "Cannot update Lazygit: offline", error: true }));
    expect(installedRow("Lazygit").getByRole("button", { name: "Update to 1.1.0" })).toBeEnabled();
  });

  it("happen automatically as the switch says, which can be turned off", async () => {
    vi.mocked(Plugins.AutoUpdate).mockResolvedValue(true);
    render(<PluginsView />);
    await waitFor(() => expect(toggle()).toBeChecked());
    await userEvent.click(toggle());
    expect(Plugins.SetAutoUpdate).toHaveBeenCalledWith(false);
    expect(toggle()).not.toBeChecked();
    // Another window turns it back on.
    vi.mocked(Plugins.AutoUpdate).mockResolvedValue(true);
    await act(() => emit("plugins:changed"));
    await waitFor(() => expect(toggle()).toBeChecked());
  });

  it("keep the switch as it was when it can't be saved", async () => {
    vi.mocked(Plugins.AutoUpdate).mockResolvedValue(false);
    vi.mocked(Plugins.SetAutoUpdate).mockRejectedValue(new Error("read-only"));
    render(<PluginsView />);
    await waitFor(() => expect(toggle()).not.toBeChecked());
    await userEvent.click(toggle());
    await waitFor(() => expect(useApp.getState().toast).toMatchObject({ text: "Cannot turn on automatic updates: read-only", error: true }));
    expect(toggle()).not.toBeChecked();
  });

  it("leave the switch off while the setting can't be read", async () => {
    vi.mocked(Plugins.AutoUpdate).mockRejectedValue(new Error("gone"));
    render(<PluginsView />);
    await waitFor(() => expect(Plugins.AutoUpdate).toHaveBeenCalled());
    expect(toggle()).toBeDisabled();
  });
});
