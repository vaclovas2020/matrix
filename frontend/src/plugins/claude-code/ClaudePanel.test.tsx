import { act, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { FS, Term, type ClaudeSession } from "../../api";
import { Sidebar } from "../../components/Sidebar";
import { termKey, useApp } from "../../store";
import * as terminals from "../../terminals";
import { remote, target, termTab } from "../../test/fixtures";
import { createAPI } from "../api";
import { removeContributions } from "../registry";
import { ClaudePanel as Panel } from "./ClaudePanel";
import claudeCode from ".";

vi.mock("../../buffers");
vi.mock("../../terminals");

const api = createAPI("claude-code", []);
const ClaudePanel = () => <Panel api={api} />;

const id1 = "0a68c73b-7b5a-4554-a5aa-f3098d635b68";
const id2 = "10ac8f8f-4545-40c8-991f-a5561ee57d98";
const now = Math.floor(Date.now() / 1000);
const sessions: ClaudeSession[] = [
  { id: id1, title: "Fix the build", mtime: now - 120 },
  { id: id2, title: "Add a panel", mtime: now - 3 * 24 * 3600 },
];

beforeEach(() => {
  useApp.setState({ ...useApp.getInitialState(), conn: remote, target, root: "/repo" }, true);
  vi.mocked(terminals.create).mockReturnValue({ cols: 80, rows: 24 });
  vi.mocked(FS.ClaudeSessions).mockResolvedValue(sessions);
});

afterEach(() => removeContributions("claude-code"));

it("lists the sessions of the open folder, newest first", async () => {
  render(<ClaudePanel />);
  expect(screen.getByText("Loading…")).toBeInTheDocument();
  expect(await screen.findByText("Fix the build")).toBeInTheDocument();
  expect(FS.ClaudeSessions).toHaveBeenCalledWith("c1", "/repo");
  expect(screen.getAllByRole("button", { name: /ago|Fix|Add/ }).map((b) => b.title)).toEqual(["Fix the build", "Add a panel"]);
  expect(screen.getByText("2 min. ago")).toBeInTheDocument();
});

it("resumes a session in a tab of the main area", async () => {
  render(<ClaudePanel />);
  await userEvent.click(await screen.findByText("Fix the build"));
  expect(Term.Open).toHaveBeenCalledWith(expect.objectContaining({ kind: "remote", connId: "c1", cwd: "/repo", command: `claude --resume ${id1}` }));
  const tab = useApp.getState().terms[0];
  expect(tab).toMatchObject({ title: "Fix the build", session: id1, place: "editor" });
  expect(useApp.getState().active).toBe(termKey(tab.id));
  // Marked as open; a second click shows the same tab.
  expect(screen.getByLabelText("Open")).toBeInTheDocument();
  await userEvent.click(screen.getByText("Fix the build"));
  expect(Term.Open).toHaveBeenCalledTimes(1);
});

it("starts a new session", async () => {
  render(<ClaudePanel />);
  await userEvent.click(screen.getByRole("button", { name: "New Claude session on the remote host" }));
  expect(Term.Open).toHaveBeenCalledWith(expect.objectContaining({ command: "claude" }));
  expect(useApp.getState().terms[0].place).toBe("editor");
});

it("lists them again when asked, and when a Claude tab closes", async () => {
  useApp.setState({ terms: [termTab("t1", { session: id1, tag: "claude" })] });
  render(<ClaudePanel />);
  await screen.findByText("Fix the build");
  vi.mocked(FS.ClaudeSessions).mockResolvedValue([{ id: id2, title: "Renamed", mtime: now }]);
  await userEvent.click(screen.getByRole("button", { name: "Refresh" }));
  expect(await screen.findByText("Renamed")).toBeInTheDocument();
  vi.mocked(FS.ClaudeSessions).mockResolvedValue([]);
  act(() => useApp.setState({ terms: [] }));
  expect(await screen.findByText("No Claude sessions in this folder yet.")).toBeInTheDocument();
  expect(FS.ClaudeSessions).toHaveBeenCalledTimes(3);
});

it("removes a session, and lists them again", async () => {
  render(<ClaudePanel />);
  await screen.findByText("Fix the build");
  vi.mocked(FS.ClaudeSessions).mockResolvedValue([sessions[1]]);
  const [first] = screen.getAllByRole("button", { name: "Remove session" });
  await userEvent.click(first);
  await act(async () => {
    const dialog = useApp.getState().dialog;
    if (dialog?.kind === "confirm") dialog.resolve("remove");
  });
  expect(FS.DeleteClaudeSession).toHaveBeenCalledWith("c1", "/repo", id1);
  await waitFor(() => expect(screen.queryByText("Fix the build")).not.toBeInTheDocument());
  expect(screen.getByText("Add a panel")).toBeInTheDocument();
});

it("removes all sessions", async () => {
  vi.mocked(FS.DeleteClaudeSessions).mockResolvedValue(2);
  render(<ClaudePanel />);
  const removeAll = screen.getByRole("button", { name: "Remove all sessions" });
  expect(removeAll).toBeDisabled();
  await screen.findByText("Fix the build");
  vi.mocked(FS.ClaudeSessions).mockResolvedValue([]);
  await userEvent.click(removeAll);
  await act(async () => {
    const dialog = useApp.getState().dialog;
    if (dialog?.kind === "confirm") dialog.resolve("remove");
  });
  expect(FS.DeleteClaudeSessions).toHaveBeenCalledWith("c1", "/repo");
  expect(await screen.findByText("No Claude sessions in this folder yet.")).toBeInTheDocument();
  expect(removeAll).toBeDisabled();
});

it("keeps the list when removing is cancelled", async () => {
  render(<ClaudePanel />);
  await screen.findByText("Fix the build");
  await userEvent.click(screen.getByRole("button", { name: "Remove all sessions" }));
  await act(async () => useApp.getState().dialog?.resolve(null as never));
  expect(FS.DeleteClaudeSessions).not.toHaveBeenCalled();
  expect(FS.ClaudeSessions).toHaveBeenCalledTimes(1);
});

it("shows an error, and tries again", async () => {
  vi.mocked(FS.ClaudeSessions).mockRejectedValue(new Error("permission denied"));
  render(<ClaudePanel />);
  expect(await screen.findByText("permission denied")).toBeInTheDocument();
  vi.mocked(FS.ClaudeSessions).mockResolvedValue(null);
  await userEvent.click(screen.getByRole("button", { name: "Retry" }));
  expect(await screen.findByText("No Claude sessions in this folder yet.")).toBeInTheDocument();
});

it("never shows another folder's sessions", async () => {
  let resolve!: (v: ClaudeSession[]) => void;
  render(<ClaudePanel />);
  await screen.findByText("Fix the build");
  vi.mocked(FS.ClaudeSessions).mockReturnValue(new Promise((r) => (resolve = r)) as ReturnType<typeof FS.ClaudeSessions>);
  act(() => useApp.setState({ root: "/other" }));
  expect(screen.queryByText("Fix the build")).not.toBeInTheDocument();
  expect(screen.getByText("Loading…")).toBeInTheDocument();
  await act(async () => resolve([{ id: id2, title: "Other folder", mtime: now }]));
  expect(screen.getByText("Other folder")).toBeInTheDocument();
});

it("asks for a folder first", () => {
  useApp.setState({ root: null });
  render(<ClaudePanel />);
  expect(screen.getByText("Open a folder to see its Claude sessions.")).toBeInTheDocument();
  expect(screen.getByRole("button", { name: "Refresh" })).toBeDisabled();
  expect(FS.ClaudeSessions).not.toHaveBeenCalled();
});

it("is the sidebar's Claude view", async () => {
  void claudeCode.activate(api);
  useApp.setState({ sidebarView: "claude" });
  render(<Sidebar />);
  expect(await screen.findByText("Fix the build")).toBeInTheDocument();
});
