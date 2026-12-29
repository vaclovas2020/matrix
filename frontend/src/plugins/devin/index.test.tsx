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
import { devin } from "./sessions";
import plugin from ".";

vi.mock("../../buffers");
vi.mock("../../terminals");

beforeEach(() => {
  vi.resetAllMocks();
  devin.forget();
  vi.mocked(Term.Open).mockResolvedValue(undefined);
  vi.mocked(terminals.create).mockReturnValue({ cols: 80, rows: 24 });
  useApp.setState({ ...useApp.getInitialState(), conn: remote, target, root: "/repo", sidebarView: "devin" }, true);
  void plugin.activate(createAPI("devin", []));
});
afterEach(() => removeContributions("devin"));

it("lists the folder's sessions in the sidebar, and resumes one", async () => {
  const sessions = [{ id: "brave-otter", title: "Fix the build", last_activity_at: Date.now() / 1000 - 120 }];
  vi.mocked(Shell.Run)
    .mockResolvedValueOnce({ code: 0, stdout: "devin", stderr: "" })
    .mockResolvedValue({ code: 0, stdout: JSON.stringify(sessions), stderr: "" });
  render(<Sidebar />);
  expect(await screen.findByText("2 min. ago")).toBeInTheDocument();
  await userEvent.click(screen.getByText("Fix the build"));
  expect(Term.Open).toHaveBeenCalledWith(expect.objectContaining({ kind: "remote", command: "devin --resume brave-otter" }));
});

it("says when Devin isn't installed", async () => {
  vi.mocked(Shell.Run).mockResolvedValue({ code: 1, stdout: "", stderr: "" });
  render(<Sidebar />);
  expect(await screen.findByText("Devin isn't installed on me@box. Start a session to install it.")).toBeInTheDocument();
});
