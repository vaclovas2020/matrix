import { act, fireEvent, render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import App from "./App";
import { FS, Term } from "./api";
import * as buffers from "./buffers";
import { confirmDialog, useApp } from "./store";
import * as terminals from "./terminals";
import { openFileTab, remote, target } from "./test/fixtures";

vi.mock("./buffers");
vi.mock("./terminals");
// Monaco has its own tests.
vi.mock("./components/EditorArea", () => ({ EditorArea: () => <textarea aria-label="editor" /> }));

const state = useApp.getState;

beforeEach(() => {
  vi.mocked(terminals.create).mockReturnValue({ cols: 80, rows: 24 });
  vi.mocked(terminals.attach).mockReturnValue(() => {});
  vi.mocked(buffers.snapshot).mockReturnValue({ content: "text", version: 1 });
  vi.mocked(FS.WriteFile).mockResolvedValue({ mtime: 2, conflict: false });
  vi.mocked(FS.PickLocal).mockResolvedValue({ root: "", file: "" });
  useApp.setState(
    { ...useApp.getInitialState(), conn: remote, target, root: "/repo", files: [openFileTab("/repo/a.txt")], active: "/repo/a.txt" },
    true,
  );
});

describe("shortcuts", () => {
  /** Presses a key in the editor. Returns whether the editor got to see it. */
  async function press(init: KeyboardEventInit) {
    const seen = vi.fn<() => void>();
    const editor = screen.getByLabelText("editor");
    editor.addEventListener("keydown", seen);
    await act(async () => void fireEvent.keyDown(editor, init));
    return seen.mock.calls.length > 0;
  }

  it("⌘S saves, without the editor seeing the key", async () => {
    render(<App />);
    expect(await press({ key: "s", metaKey: true })).toBe(false);
    expect(FS.WriteFile).toHaveBeenCalledWith("c1", "/repo/a.txt", "text", 1);
  });

  it("⌘O asks for a local file", async () => {
    render(<App />);
    await press({ key: "o", metaKey: true });
    expect(FS.PickLocal).toHaveBeenCalledOnce();
  });

  it("⌘W closes the current tab", async () => {
    render(<App />);
    await press({ key: "w", metaKey: true });
    expect(state().files).toEqual([]);
  });

  it("⇧⌘V switches a markdown file between its text and its preview", async () => {
    render(<App />);
    // Not for other files: the editor gets the key.
    expect(await press({ code: "KeyV", key: "v", metaKey: true, shiftKey: true })).toBe(true);
    expect(state().markdownPreview).toBe(false);
    act(() => useApp.setState({ files: [openFileTab("/repo/README.md")], active: "/repo/README.md" }));
    expect(await press({ code: "KeyV", key: "v", metaKey: true, shiftKey: true })).toBe(false);
    expect(state().markdownPreview).toBe(true);
    await press({ code: "KeyV", key: "v", metaKey: true, shiftKey: true });
    expect(state().markdownPreview).toBe(false);
  });

  it("⌘B hides and shows the sidebar", async () => {
    render(<App />);
    const before = state().sidebarOpen;
    await press({ key: "b", metaKey: true });
    expect(state().sidebarOpen).toBe(!before);
  });

  it("⌃⇧` opens another terminal", async () => {
    render(<App />);
    await press({ code: "Backquote", key: "~", ctrlKey: true, shiftKey: true });
    expect(Term.Open).toHaveBeenCalledWith(expect.objectContaining({ kind: "remote" }));
  });

  it("leaves other keys to the editor", async () => {
    render(<App />);
    expect(await press({ key: "s" })).toBe(true);
    expect(await press({ key: "s", metaKey: true, shiftKey: true })).toBe(true);
    expect(await press({ key: "s", metaKey: true, ctrlKey: true })).toBe(true);
    expect(FS.WriteFile).not.toHaveBeenCalled();
  });

  it("do nothing while a dialog is open", async () => {
    render(<App />);
    await act(async () => void confirmDialog("Sure?", "", [{ id: "ok", label: "OK" }]));
    await press({ key: "w", metaKey: true });
    expect(state().files).toHaveLength(1);
  });
});

it("shows the title, the status bar and messages", async () => {
  render(<App />);
  expect(screen.getByText("a.txt — me@box:/repo — Matrix")).toBeInTheDocument();
  expect(screen.getByText("me@box")).toBeInTheDocument();
  act(() => useApp.setState({ toast: { id: "1", text: "Saved", error: false } }));
  expect(screen.getByText("Saved")).toBeInTheDocument();
});
