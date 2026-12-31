import { act, fireEvent, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { Application } from "@wailsio/runtime";
import { beforeEach, expect, it, vi } from "vitest";
import { contribute } from "../plugins/registry";
import { ABOUT_KEY, CHANGELOG_KEY, MCP_KEY, PLUGINS_KEY, useApp } from "../store";
import { withClaudeCode } from "../test/plugins";
import { checkForUpdates } from "../updates";
import { ActivityBar } from "./ActivityBar";

vi.mock("../updates", () => ({ checkForUpdates: vi.fn<() => Promise<void>>(async () => {}) }));

beforeEach(() => {
  useApp.setState(useApp.getInitialState(), true);
  vi.mocked(checkForUpdates).mockClear();
  vi.mocked(Application.Quit).mockClear();
});

const pressed = () => screen.queryAllByRole("button", { pressed: true }).map((b) => b.title);

it("switches views, and hides the sidebar when the current one is clicked again", async () => {
  render(<ActivityBar />);
  expect(pressed()).toEqual(["Files"]);
  await userEvent.click(screen.getByRole("button", { name: "Git" }));
  expect(useApp.getState()).toMatchObject({ sidebarView: "git", sidebarOpen: true });
  expect(pressed()).toEqual(["Git"]);
  await userEvent.click(screen.getByRole("button", { name: "Git" }));
  expect(useApp.getState().sidebarOpen).toBe(false);
  expect(pressed()).toEqual([]);
});

it("hides and shows the sidebar without changing the view", async () => {
  useApp.setState({ sidebarView: "git" });
  render(<ActivityBar />);
  await userEvent.click(screen.getByRole("button", { name: "Hide sidebar" }));
  expect(useApp.getState()).toMatchObject({ sidebarView: "git", sidebarOpen: false });
  await userEvent.click(screen.getByRole("button", { name: "Show sidebar" }));
  expect(useApp.getState()).toMatchObject({ sidebarView: "git", sidebarOpen: true });
});

it("shows the views of plugins after its own", async () => {
  const off = withClaudeCode();
  render(<ActivityBar />);
  expect(screen.getAllByRole("button", { pressed: false }).map((b) => b.title).slice(0, 2)).toEqual(["Git", "Claude"]);
  await userEvent.click(screen.getByRole("button", { name: "Claude" }));
  expect(useApp.getState()).toMatchObject({ sidebarView: "claude", sidebarOpen: true });
  expect(pressed()).toEqual(["Claude"]);
  // Once the plugin is disabled, its view goes and the files are shown.
  act(off);
  expect(screen.queryByRole("button", { name: "Claude" })).not.toBeInTheDocument();
  expect(pressed()).toEqual(["Files"]);
});

const openMenu = () => userEvent.click(screen.getByRole("button", { name: "Menu" }));
const items = () =>
  [...screen.getByRole("menu", { name: "Matrix" }).querySelectorAll("li")].map((li) => (li.getAttribute("role") === "separator" ? "-" : li.textContent));

it("opens the Matrix menu below the sidebar and page buttons", async () => {
  render(<ActivityBar />);
  const buttons = screen.getAllByRole("button").map((b) => b.getAttribute("aria-label"));
  expect(buttons.slice(-4)).toEqual(["Hide sidebar", "MCP Tools", "Plugins", "Menu"]);
  expect(screen.queryByRole("menu")).toBeNull();
  await openMenu();
  expect(screen.getByRole("button", { name: "Menu" })).toHaveAttribute("aria-expanded", "true");
  expect(items()).toEqual(["About Matrix", "Release Notes…", "Plugins…", "Check for Updates…", "-", "Quit Matrix"]);
  await openMenu();
  expect(screen.queryByRole("menu")).toBeNull();
});

it("opens the MCP Tools page, and shows when it is the active tab", async () => {
  render(<ActivityBar />);
  const tools = screen.getByRole("button", { name: "MCP Tools" });
  expect(tools).not.toHaveAttribute("aria-current");
  await userEvent.click(tools);
  expect(useApp.getState()).toMatchObject({ pages: [MCP_KEY], active: MCP_KEY });
  expect(tools).toHaveAttribute("aria-current", "page");
  expect(screen.getByRole("button", { name: "Plugins" })).not.toHaveAttribute("aria-current");
});

it("opens the Plugins page, and shows when it is the active tab", async () => {
  render(<ActivityBar />);
  const plugins = screen.getByRole("button", { name: "Plugins" });
  expect(plugins).not.toHaveAttribute("aria-current");
  expect(plugins).toHaveClass("text-fg-muted");
  await userEvent.click(plugins);
  expect(useApp.getState()).toMatchObject({ pages: [PLUGINS_KEY], active: PLUGINS_KEY });
  expect(plugins).toHaveAttribute("aria-current", "page");
  expect(plugins).toHaveClass("text-fg");
  // It doesn't count as a sidebar view.
  expect(pressed()).toEqual(["Files"]);
});

it("opens the pages of plugins that ask for a button, below the sidebar's", async () => {
  const page = (id: string, activityBar?: boolean) => contribute("pages", "p", { id, title: id, activityBar, render: () => null });
  const offs = [page("Graphs", true), page("Hidden")];
  render(<ActivityBar />);
  const labels = () => screen.getAllByRole("button").map((b) => b.getAttribute("aria-label"));
  expect(labels().slice(-5)).toEqual(["Hide sidebar", "Graphs", "MCP Tools", "Plugins", "Menu"]);
  const graphs = screen.getByRole("button", { name: "Graphs" });
  await userEvent.click(graphs);
  expect(useApp.getState()).toMatchObject({ pages: ["page:Graphs"], active: "page:Graphs" });
  expect(graphs).toHaveAttribute("aria-current", "page");
  act(() => offs.forEach((off) => off()));
  expect(labels().slice(-4)).toEqual(["Hide sidebar", "MCP Tools", "Plugins", "Menu"]);
});

it("offers to restart once an update is ready", async () => {
  useApp.setState((s) => ({ update: { ...s.update, ready: "1.6.0" } }));
  render(<ActivityBar />);
  await openMenu();
  expect(items()).toEqual(["About Matrix", "Release Notes…", "Plugins…", "Restart to Update…", "-", "Quit Matrix"]);
  await userEvent.click(screen.getByRole("menuitem", { name: "Restart to Update…" }));
  expect(checkForUpdates).toHaveBeenCalledOnce();
});

it("runs the item picked and closes", async () => {
  render(<ActivityBar />);
  const pick = async (label: string) => {
    await openMenu();
    await userEvent.click(screen.getByRole("menuitem", { name: label }));
    expect(screen.queryByRole("menu")).toBeNull();
  };
  await pick("About Matrix");
  expect(useApp.getState().active).toBe(ABOUT_KEY);
  await pick("Release Notes…");
  expect(useApp.getState().active).toBe(CHANGELOG_KEY);
  await pick("Plugins…");
  expect(useApp.getState().active).toBe(PLUGINS_KEY);
  await pick("Check for Updates…");
  expect(checkForUpdates).toHaveBeenCalledOnce();
  await pick("Quit Matrix");
  expect(Application.Quit).toHaveBeenCalledOnce();
});

it("closes on Escape, a click outside, or leaving the window", async () => {
  render(<ActivityBar />);
  await openMenu();
  await userEvent.keyboard("{Escape}");
  expect(screen.queryByRole("menu")).toBeNull();
  await openMenu();
  await userEvent.click(document.querySelector(".fixed.inset-0")!);
  expect(screen.queryByRole("menu")).toBeNull();
  await openMenu();
  fireEvent.blur(window);
  expect(screen.queryByRole("menu")).toBeNull();
  // Other keys leave it open.
  await openMenu();
  await userEvent.keyboard("a");
  expect(screen.getByRole("menu")).toBeInTheDocument();
});
