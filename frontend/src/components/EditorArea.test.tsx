// Runs against the real Monaco, to check that each file keeps its own text and cursor.
import { act, fireEvent, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { Term } from "../api";
import * as buffers from "../buffers";
import { monaco } from "../monaco-setup";
import { useApp } from "../store";
import * as terminals from "../terminals";
import { openFileTab, remote, target, termTab } from "../test/fixtures";
import { EditorArea } from "./EditorArea";

vi.mock("../monaco-setup", async () => {
  const real = await import("monaco-editor/editor/editor.api");
  // The minimap and the scrollbar's ruler are painted on canvases, which jsdom doesn't have.
  const create: typeof real.editor.create = (host, options) =>
    real.editor.create(host, { ...options, minimap: { enabled: false }, overviewRulerLanes: 0 });
  return { monaco: { ...real, editor: { ...real.editor, create } } };
});
vi.mock("../terminals");

const a = "/repo/a.txt";
const b = "/repo/b.txt";
const editor = () => monaco.editor.getEditors()[0];

beforeEach(() => {
  vi.mocked(terminals.attach).mockReturnValue(() => {});
  buffers.create(a, "first\nfile", () => {});
  buffers.create(b, "second", () => {});
  useApp.setState(
    { ...useApp.getInitialState(), conn: remote, target, root: "/repo", files: [openFileTab(a), openFileTab(b)], active: a },
    true,
  );
});

describe("editor", () => {
  it("shows the text of the current tab", async () => {
    render(<EditorArea />);
    expect(editor().getValue()).toBe("first\nfile");
    await userEvent.click(screen.getByText("b.txt"));
    expect(useApp.getState().active).toBe(b);
    expect(editor().getValue()).toBe("second");
  });

  it("remembers the cursor of each file", () => {
    render(<EditorArea />);
    act(() => editor().setPosition({ lineNumber: 2, column: 3 }));
    expect(useApp.getState().cursor).toEqual({ line: 2, col: 3 });
    act(() => useApp.setState({ active: b }));
    expect(useApp.getState().cursor).toEqual({ line: 1, col: 1 });
    act(() => useApp.setState({ active: a }));
    expect(useApp.getState().cursor).toEqual({ line: 2, col: 3 });
  });

  it("shows a notice for a file that can't be edited", () => {
    useApp.setState({ files: [openFileTab("/repo/x.bin", { notice: "This file is binary" })], active: "/repo/x.bin" });
    render(<EditorArea />);
    expect(screen.getByText("This file is binary")).toBeInTheDocument();
    expect(editor().getModel()).toBeNull();
    expect(useApp.getState()).toMatchObject({ cursor: null, language: "" });
  });

  it("is removed together with the component", () => {
    render(<EditorArea />).unmount();
    expect(monaco.editor.getEditors()).toHaveLength(0);
  });
});

describe("tabs", () => {
  it("closes with the button or a middle click", async () => {
    render(<EditorArea />);
    await userEvent.click(screen.getAllByTitle("Close (⌘W)")[0]);
    expect(useApp.getState()).toMatchObject({ active: b });
    expect(buffers.get(a)).toBeUndefined();
    fireEvent(screen.getByTitle(b), new MouseEvent("auxclick", { bubbles: true, button: 1 }));
    await vi.waitFor(() => expect(useApp.getState().files).toEqual([]));
    expect(screen.getByText("Select a file to edit")).toBeInTheDocument();
  });

  it("shows terminals of the main area next to the files", async () => {
    useApp.setState({ terms: [termTab("t1", { place: "editor" }), termTab("t2")] });
    render(<EditorArea />);
    expect(screen.queryByText("t2")).not.toBeInTheDocument();
    await userEvent.click(screen.getByText("t1"));
    expect(useApp.getState().active).toBe("term:t1");
    expect(editor().getModel()).toBeNull();
    await userEvent.click(screen.getByTitle("Move to terminal panel"));
    expect(useApp.getState()).toMatchObject({ active: b, activeTerm: "t1", terminalOpen: true });
    expect(Term.Close).not.toHaveBeenCalled();
  });
});

it.each([
  ["without a workspace", { conn: null, root: null }, /connect to a host from the sidebar/],
  ["before a folder is open", { root: null }, "Open a remote folder"],
  ["before a file is open", {}, "Select a file to edit"],
])("says what to do next %s", (_name, over, text) => {
  useApp.setState({ files: [], active: null, ...over });
  render(<EditorArea />);
  expect(screen.getByText(text)).toBeInTheDocument();
});
