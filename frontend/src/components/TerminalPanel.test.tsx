import { act, fireEvent, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { Term } from "../api";
import { useApp } from "../store";
import * as terminals from "../terminals";
import { remote, target, termTab } from "../test/fixtures";
import { withClaudeCode } from "../test/plugins";
import { TermDropZone, TerminalPanel } from "./TerminalPanel";

vi.mock("../buffers");
vi.mock("../terminals");

beforeEach(() => {
  vi.resetAllMocks();
  vi.mocked(Term.Open).mockResolvedValue(undefined);
  vi.mocked(Term.Close).mockResolvedValue(undefined);
  vi.mocked(terminals.create).mockReturnValue({ cols: 80, rows: 24 });
  vi.mocked(terminals.attach).mockReturnValue(() => {});
  useApp.setState({ ...useApp.getInitialState(), conn: remote, target, root: "/repo", terminalOpen: true }, true);
});

const twoTabs = () => useApp.setState({ terms: [termTab("one"), termTab("two"), termTab("main", { place: "editor" })], activeTerm: "one" });

describe("tabs", () => {
  it("shows the panel's own terminals and switches between them", async () => {
    twoTabs();
    render(<TerminalPanel />);
    expect(screen.queryByText("main")).not.toBeInTheDocument();
    await userEvent.click(screen.getByText("two"));
    expect(useApp.getState().activeTerm).toBe("two");
    await vi.waitFor(() => expect(terminals.focus).toHaveBeenLastCalledWith("two"));
  });

  it("closes a terminal and shows the next one", async () => {
    twoTabs();
    render(<TerminalPanel />);
    await userEvent.click(screen.getAllByTitle("Kill terminal")[0]);
    expect(Term.Close).toHaveBeenCalledWith("one");
    expect(useApp.getState().activeTerm).toBe("two");
    expect(screen.queryByText("one")).not.toBeInTheDocument();
  });

  it("moves a terminal to the main area", async () => {
    twoTabs();
    render(<TerminalPanel />);
    await userEvent.click(screen.getAllByTitle("Move to main area")[1]);
    expect(useApp.getState()).toMatchObject({ active: "term:two", activeTerm: "one" });
    expect(Term.Close).not.toHaveBeenCalled();
  });
});

describe("opening terminals", () => {
  it("offers a remote and a local shell", async () => {
    render(<TerminalPanel />);
    expect(screen.getByText(/No terminals/)).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "New terminal" }));
    await userEvent.click(screen.getByRole("button", { name: "Remote shell (me@box)" }));
    expect(Term.Open).toHaveBeenLastCalledWith(expect.objectContaining({ kind: "remote", connId: "c1" }));
    expect(screen.queryByRole("button", { name: /Remote shell/ })).not.toBeInTheDocument();
  });

  it("has no remote shell without a connection", async () => {
    useApp.setState({ conn: null, target: null, root: null });
    render(<TerminalPanel />);
    await userEvent.click(screen.getByRole("button", { name: "New terminal" }));
    expect(screen.getByRole("button", { name: "Remote shell" })).toBeDisabled();
    await userEvent.click(screen.getByRole("button", { name: "Local shell (this Mac)" }));
    expect(Term.Open).toHaveBeenCalledWith(expect.objectContaining({ kind: "local" }));
  });

  it("runs Claude Code where the workspace is", async () => {
    const off = withClaudeCode();
    render(<TerminalPanel />);
    await userEvent.click(screen.getByRole("button", { name: "Claude Code" }));
    expect(Term.Open).toHaveBeenCalledWith(expect.objectContaining({ kind: "remote", cwd: "/repo", command: "claude" }));
    expect(useApp.getState().terms[0]).toMatchObject({ title: "claude", place: "panel", icon: "sparkle" });
    act(off);
    expect(screen.queryByRole("button", { name: "Claude Code" })).not.toBeInTheDocument();
  });

  it("shows a tab's own icon", () => {
    useApp.setState({ terms: [termTab("one", { icon: "sparkle" }), termTab("two")] });
    render(<TerminalPanel />);
    const paths = [...document.querySelectorAll("[draggable]")].map((tab) => tab.querySelector("path")!.getAttribute("d"));
    expect(paths[0]).toMatch(/^M8 2l1.4/);
    expect(paths[1]).toMatch(/^M2.5 3h11v10/);
  });
});

it("hides the panel without closing its terminals", async () => {
  twoTabs();
  render(<TerminalPanel />);
  await userEvent.click(screen.getByRole("button", { name: /Hide panel/ }));
  expect(useApp.getState().terminalOpen).toBe(false);
  expect(useApp.getState().terms).toHaveLength(3);
});

it("a tab can be dragged to the other area only", async () => {
  twoTabs();
  render(<TerminalPanel />);
  const { container } = render(<TermDropZone place="editor" />);
  const tab = screen.getByText("two").closest("[draggable]")!;
  const dataTransfer = { setData: vi.fn<(type: string, data: string) => void>(), effectAllowed: "", dropEffect: "" };

  fireEvent.dragStart(tab, { dataTransfer });
  await vi.waitFor(() => expect(container).not.toBeEmptyDOMElement());
  // The panel it comes from doesn't turn into a drop target.
  expect(document.querySelectorAll(".z-50")).toHaveLength(1);

  fireEvent.dragOver(container.firstElementChild!, { dataTransfer });
  fireEvent.drop(container.firstElementChild!, { dataTransfer });
  expect(useApp.getState()).toMatchObject({ active: "term:two", draggingTerm: null });
  expect(container).toBeEmptyDOMElement();
});

it("highlights the drop area only while a tab is over it", async () => {
  twoTabs();
  const { container } = render(<TermDropZone place="editor" />);
  const zone = () => container.firstElementChild!;
  const dataTransfer = { dropEffect: "" };
  const drag = async () => {
    act(() => useApp.setState({ draggingTerm: "two" }));
    await vi.waitFor(() => expect(zone()).not.toHaveClass("bg-accent/20"));
  };

  await drag();
  fireEvent.dragOver(zone(), { dataTransfer });
  expect(zone()).toHaveClass("bg-accent/20");
  fireEvent.dragLeave(zone());
  expect(zone()).not.toHaveClass("bg-accent/20");
  // A drag that ends over it leaves the next drag of the same tab not highlighted.
  fireEvent.dragOver(zone(), { dataTransfer });
  act(() => useApp.setState({ draggingTerm: null }));
  await drag();
});
