// Dirty tracking relies on Monaco's version ids, so this runs against the real Monaco.
import { afterEach, expect, it, vi } from "vitest";
import * as buffers from "./buffers";
import { monaco } from "./monaco-setup";

vi.mock("./monaco-setup", async () => ({ monaco: await import("monaco-editor/editor/editor.api") }));

const path = "/repo/a.txt";
const type = (text: string, at = path) => {
  const { model } = buffers.get(at)!;
  model.pushStackElement();
  model.pushEditOperations([], [{ range: model.getFullModelRange(), text }], () => null);
};

afterEach(() => {
  buffers.dispose(path);
  buffers.dispose("/repo/b.txt");
});

it("is dirty after an edit and clean again after undoing it", async () => {
  const onDirty = vi.fn<(dirty: boolean) => void>();
  buffers.create(path, "one", onDirty);
  expect(buffers.isDirty(path)).toBe(false);

  type("two");
  expect(buffers.isDirty(path)).toBe(true);
  expect(onDirty).toHaveBeenLastCalledWith(true);

  await buffers.get(path)!.model.undo();
  expect(buffers.snapshot(path).content).toBe("one");
  expect(buffers.isDirty(path)).toBe(false);
  expect(onDirty).toHaveBeenLastCalledWith(false);
});

it("stays dirty when the text changed while it was being saved", () => {
  buffers.create(path, "one", () => {});
  type("two");
  const { version } = buffers.snapshot(path);
  type("three");
  buffers.markSaved(path, version);
  expect(buffers.isDirty(path)).toBe(true);
});

it("is clean after its content is replaced from disk", () => {
  buffers.create(path, "one", () => {});
  type("two");
  buffers.replaceContent(path, "from disk");
  expect(buffers.snapshot(path).content).toBe("from disk");
  expect(buffers.isDirty(path)).toBe(false);
});

it("keeps Windows line endings", () => {
  buffers.create(path, "a\r\nb", () => {});
  expect(buffers.snapshot(path).content).toBe("a\r\nb");
});

it("keeps text and unsaved state when the file is renamed", () => {
  buffers.create(path, "one", () => {});
  type("two");
  buffers.rename(path, "/repo/b.txt", () => {});
  expect(buffers.get(path)).toBeUndefined();
  expect(buffers.snapshot("/repo/b.txt").content).toBe("two");
  expect(buffers.isDirty("/repo/b.txt")).toBe(true);
});

it("refuses a snapshot of a file that isn't open", () => {
  expect(() => buffers.snapshot("/nope")).toThrow("no buffer for /nope");
});

it("replaces a preview of the file when it opens or is renamed to", () => {
  const preview = monaco.editor.createModel("old", undefined, monaco.Uri.from({ scheme: "remote", path }));
  buffers.create(path, "new", () => {});
  expect(preview.isDisposed()).toBe(true);
  expect(buffers.get(path)!.model.getValue()).toBe("new");

  const other = monaco.editor.createModel("old", undefined, monaco.Uri.from({ scheme: "remote", path: "/repo/b.txt" }));
  buffers.rename(path, "/repo/b.txt", () => {});
  expect(other.isDisposed()).toBe(true);
  expect(buffers.snapshot("/repo/b.txt").content).toBe("new");
});

it("tells listeners about saves", () => {
  const listener = vi.fn<(path: string) => void>();
  const stop = buffers.onSaved(listener);
  buffers.create(path, "one", () => {});
  buffers.markSaved(path, 1);
  buffers.markSaved("/nope", 1);
  stop();
  buffers.markSaved(path, 1);
  expect(listener.mock.calls).toEqual([[path]]);
});

it("reveals a place once, in its own file, while it is fresh", () => {
  const range = { startLineNumber: 2, startColumn: 1, endLineNumber: 2, endColumn: 4 };
  expect(buffers.takeReveal(path)).toBeNull();
  buffers.revealWhenShown(path, range);
  expect(buffers.takeReveal("/repo/b.txt")).toBeNull();
  expect(buffers.takeReveal(path)).toEqual(range);
  expect(buffers.takeReveal(path)).toBeNull();

  vi.useFakeTimers();
  try {
    buffers.revealWhenShown(path, range);
    vi.advanceTimersByTime(60_000);
    expect(buffers.takeReveal(path)).toBeNull();
  } finally {
    vi.useRealTimers();
  }
});
