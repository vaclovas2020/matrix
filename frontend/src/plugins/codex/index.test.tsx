import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { Shell, Term } from "../../api";
import { Sidebar } from "../../components/Sidebar";
import { useApp } from "../../store";
import * as terminals from "../../terminals";
import { remote, target } from "../../test/fixtures";
import { createAPI } from "../api";
import { labelText, removeContributions, useContributions } from "../registry";
import { codex } from "./sessions";
import plugin from ".";

vi.mock("../../buffers");
vi.mock("../../terminals");

const id = "019b6000-0000-7000-8000-000000000001";
const answer = (code: number, stdout: string) => vi.mocked(Shell.Run).mockResolvedValueOnce({ code, stdout, stderr: "" });

beforeEach(() => {
  vi.resetAllMocks();
  codex.forget();
  vi.mocked(Term.Open).mockResolvedValue(undefined);
  vi.mocked(terminals.create).mockReturnValue({ cols: 80, rows: 24 });
  useApp.setState({ ...useApp.getInitialState(), conn: remote, target, root: "/repo", sidebarView: "codex" }, true);
  void plugin.activate(createAPI("codex", []));
});

afterEach(() => removeContributions("codex"));

it("lists the folder's sessions in the sidebar, and resumes one", async () => {
  answer(0, "codex");
  const reply = { id: "matrix-0", result: { data: [{ id, preview: "Fix the build", updatedAt: Date.now() / 1000 - 120 }] } };
  // Listed again when the session's tab opens.
  vi.mocked(Shell.Run).mockResolvedValue({ code: 0, stdout: `${JSON.stringify(reply)}\nexit:0`, stderr: "" });
  render(<Sidebar />);
  await userEvent.click(await screen.findByText("Fix the build"));
  expect(screen.getByText("2 min. ago")).toBeInTheDocument();
  expect(Term.Open).toHaveBeenCalledWith(expect.objectContaining({ kind: "remote", command: `codex resume ${id}` }));
});

it("says when Codex isn't installed", async () => {
  answer(1, "");
  render(<Sidebar />);
  expect(await screen.findByText("Codex isn't installed on me@box. Start a session to install it.")).toBeInTheDocument();
  expect(screen.getByRole("button", { name: "Remove all sessions" })).toBeDisabled();
});

it("adds its buttons and the option for a new session", async () => {
  const { statusItems, terminalButtons, sessionOptions } = useContributions.getState();
  const ws = { connId: "local", root: "/repo", remote: false, where: "this Mac" };
  expect(labelText(statusItems[0].title, ws)).toBe("Run Codex locally");
  expect(labelText(terminalButtons[0].title, { ...ws, remote: true })).toBe("Run Codex on the remote host");
  expect(labelText(sessionOptions[0].detail, ws)).toBe("Codex on this Mac");
  for (const item of [statusItems[0], terminalButtons[0], sessionOptions[0]]) await item.run();
  expect(useApp.getState().terms.map((t) => t.place)).toEqual(["editor", "panel", "editor"]);
});
