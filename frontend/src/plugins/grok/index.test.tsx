import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { Shell, Term } from "../../api";
import { Sidebar } from "../../components/Sidebar";
import { useApp } from "../../store";
import * as terminals from "../../terminals";
import { remote, target } from "../../test/fixtures";
import { createAPI } from "../api";
import { removeContributions } from "../registry";
import { grok } from "./sessions";
import plugin from ".";

vi.mock("../../buffers");
vi.mock("../../terminals");

const id = "61f59380-dde2-4491-8632-452c6da3e2a3";

beforeEach(() => {
  vi.resetAllMocks();
  grok.forget();
  vi.mocked(Term.Open).mockResolvedValue(undefined);
  vi.mocked(terminals.create).mockReturnValue({ cols: 80, rows: 24 });
  useApp.setState({ ...useApp.getInitialState(), conn: remote, target, root: "/repo", sidebarView: "grok" }, true);
  void plugin.activate(createAPI("grok", []));
});
afterEach(() => removeContributions("grok"));

it("lists the folder's sessions in the sidebar, and resumes one", async () => {
  const sessions = [{ sessionId: id, cwd: "/repo", title: "Fix the build", updatedAt: new Date(Date.now() - 120_000).toISOString() }];
  vi.mocked(Shell.Run)
    .mockResolvedValueOnce({ code: 0, stdout: "grok", stderr: "" })
    .mockResolvedValue({ code: 0, stdout: `${JSON.stringify({ jsonrpc: "2.0", id: "matrix-0", result: { sessions } })}\nexit:0`, stderr: "" });
  render(<Sidebar />);
  expect(await screen.findByText("2 min. ago")).toBeInTheDocument();
  await userEvent.click(screen.getByText("Fix the build"));
  expect(Term.Open).toHaveBeenCalledWith(expect.objectContaining({ kind: "remote", command: `grok --resume ${id}` }));
});

it("says when Grok isn't installed", async () => {
  vi.mocked(Shell.Run).mockResolvedValue({ code: 1, stdout: "", stderr: "" });
  render(<Sidebar />);
  expect(await screen.findByText("Grok isn't installed on me@box. Start a session to install it.")).toBeInTheDocument();
});
