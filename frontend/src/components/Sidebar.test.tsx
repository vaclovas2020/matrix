import { act, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, expect, it, vi } from "vitest";
import { FS, SSH, type ConnectResult } from "../api";
import { useApp } from "../store";
import { entry, remote, target } from "../test/fixtures";
import { withClaudeCode } from "../test/plugins";
import { Sidebar } from "./Sidebar";

vi.mock("../buffers");
vi.mock("../terminals");

const local = { ...remote, id: "local", label: "This Mac" };

beforeEach(() => {
  useApp.setState(useApp.getInitialState(), true);
  vi.mocked(FS.ListDir).mockResolvedValue([entry("/work/repo/a.txt")]);
});

it("leads from connecting, to picking a folder, to its files", async () => {
  render(<Sidebar />);
  expect(screen.getByText("SSH hosts")).toBeInTheDocument();
  useApp.setState({ conn: remote, target });
  expect(await screen.findByRole("button", { name: "Open Folder" })).toBeInTheDocument();
  useApp.setState({ root: "/work/repo" });
  expect(await screen.findByTitle("/work/repo/a.txt")).toBeInTheDocument();
  expect(screen.getByText("repo")).toBeInTheDocument();
});

it("shows a plugin's view, or the files while it isn't there", async () => {
  vi.mocked(FS.ClaudeSessions).mockResolvedValue([]);
  useApp.setState({ conn: remote, target, root: "/work/repo", sidebarView: "claude" });
  render(<Sidebar />);
  expect(await screen.findByTitle("/work/repo/a.txt")).toBeInTheDocument();
  const off = withClaudeCode();
  expect(await screen.findByText("No Claude sessions in this folder yet.")).toBeInTheDocument();
  act(off);
  expect(screen.queryByText("Claude sessions")).not.toBeInTheDocument();
  expect(screen.getByTitle("/work/repo/a.txt")).toBeVisible();
});

it("disconnects from a host", async () => {
  useApp.setState({ conn: remote, target, root: "/work/repo" });
  render(<Sidebar />);
  expect(screen.queryByRole("button", { name: /Open Local File/ })).not.toBeInTheDocument();
  await userEvent.click(screen.getByRole("button", { name: "Disconnect" }));
  expect(SSH.Disconnect).toHaveBeenCalledWith("c1");
  expect(await screen.findByText("SSH hosts")).toBeInTheDocument();
});

it("closes a local folder", async () => {
  useApp.setState({ conn: local, root: "/work/repo" });
  render(<Sidebar />);
  expect(screen.getByRole("button", { name: /Open Local File/ })).toBeInTheDocument();
  await userEvent.click(screen.getByRole("button", { name: "Close Folder" }));
  expect(useApp.getState()).toMatchObject({ conn: null, root: null });
  expect(SSH.Disconnect).not.toHaveBeenCalled();
});

it("reads the files again on refresh", async () => {
  useApp.setState({ conn: remote, target, root: "/work/repo" });
  render(<Sidebar />);
  await screen.findByTitle("/work/repo/a.txt");
  vi.mocked(FS.ListDir).mockResolvedValue([entry("/work/repo/new.txt")]);
  await userEvent.click(screen.getByRole("button", { name: "Refresh" }));
  expect(await screen.findByTitle("/work/repo/new.txt")).toBeInTheDocument();
});

it("reconnects after a dropped connection", async () => {
  useApp.setState({ target, root: "/work/repo" });
  let finish!: (r: ConnectResult) => void;
  vi.mocked(SSH.Connect).mockReturnValue(new Promise<ConnectResult>((r) => (finish = r)) as ReturnType<typeof SSH.Connect>);
  render(<Sidebar />);
  expect(screen.getByText("Disconnected from box.")).toBeInTheDocument();
  await userEvent.click(screen.getByRole("button", { name: "Reconnect" }));
  expect(screen.getByRole("button", { name: "Reconnecting…" })).toBeDisabled();
  finish({ connection: remote, needPassword: false, needPassphrase: "", error: "" });
  await vi.waitFor(() => expect(screen.queryByText("Disconnected from box.")).not.toBeInTheDocument());
  expect(useApp.getState()).toMatchObject({ conn: remote, root: "/work/repo" });
});

it("hides the files while Git is shown, and keeps their folders expanded", async () => {
  // jsdom has no stylesheet, so look for the class that hides things.
  const shown = () => !screen.getByTitle("/work/repo/src/b.txt").closest(".hidden");
  useApp.setState({ conn: remote, target, root: "/work/repo" });
  vi.mocked(FS.ListDir).mockImplementation((async (_id: string, dir: string) =>
    dir === "/work/repo" ? [entry("/work/repo/src", true)] : [entry("/work/repo/src/b.txt")]) as unknown as typeof FS.ListDir);
  render(<Sidebar />);
  await userEvent.click(await screen.findByTitle("/work/repo/src"));
  await screen.findByTitle("/work/repo/src/b.txt");
  expect(shown()).toBe(true);
  useApp.setState({ sidebarView: "git" });
  expect(await screen.findByText("Git")).toBeInTheDocument();
  expect(shown()).toBe(false);
  useApp.setState({ sidebarView: "files" });
  await vi.waitFor(() => expect(screen.queryByText("Git")).not.toBeInTheDocument());
  expect(shown()).toBe(true);
});
