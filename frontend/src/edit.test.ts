import { beforeEach, describe, expect, it, vi } from "vitest";
import { emit } from "./test/wails-runtime";

/** A stand-in for a Monaco editor. */
function fakeEditor(over: { text?: boolean; widget?: boolean; model?: boolean } = {}) {
  const focus: (() => void)[] = [];
  const dispose: (() => void)[] = [];
  const changes: (() => void)[] = [];
  const find = { run: vi.fn<() => Promise<void>>(async () => {}) };
  const model = { undo: false, redo: false, canUndo: () => model.undo, canRedo: () => model.redo };
  return {
    text: over.text ?? false,
    widget: over.widget ?? false,
    hasTextFocus() {
      return this.text;
    },
    hasWidgetFocus() {
      return this.widget || this.text;
    },
    model,
    getModel: () => (over.model === false ? null : model),
    trigger: vi.fn<(source: string, handlerId: string, payload: unknown) => void>(),
    focus: vi.fn<() => void>(),
    getAction: vi.fn<(id: string) => typeof find | null>((id) => (id === "actions.find" ? find : null)),
    find,
    onDidFocusEditorWidget: (cb: () => void) => focus.push(cb),
    onDidDispose: (cb: () => void) => dispose.push(cb),
    onDidBlurEditorWidget: (cb: () => void) => changes.push(cb),
    onDidChangeModel: (cb: () => void) => changes.push(cb),
    onDidChangeModelContent: (cb: () => void) => changes.push(cb),
    /** As if its text changed. */
    changeIt() {
      changes.forEach((cb) => cb());
    },
    /** As if the user clicked into it. */
    focusIt() {
      focus.forEach((cb) => cb());
    },
    disposeIt() {
      dispose.forEach((cb) => cb());
    },
  };
}
type FakeEditor = ReturnType<typeof fakeEditor>;

const state = vi.hoisted(() => ({
  editors: [] as unknown[],
  created: [] as ((ed: unknown) => void)[],
}));

vi.mock("./monaco-setup", () => ({
  monaco: {
    editor: {
      getEditors: () => state.editors,
      onDidCreateEditor: (cb: (ed: unknown) => void) => state.created.push(cb),
    },
  },
}));

const { editState, find, reportEditState, undoOrRedo } = await import("./edit");
const { Windows } = await import("./api");

/** Makes editors, as Monaco would, telling the page about each. */
function editors(...eds: FakeEditor[]) {
  state.editors = eds;
  for (const ed of eds) state.created.forEach((cb) => cb(ed));
  return eds;
}

beforeEach(() => {
  document.body.innerHTML = "";
  state.editors = [];
  document.execCommand = vi.fn<(command: string) => boolean>(() => true);
  document.queryCommandEnabled = vi.fn<(command: string) => boolean>(() => true);
});

/** Puts an element in the page with the focus in it. */
function focused<T extends HTMLElement>(html: string, selector: string): T {
  document.body.innerHTML = html;
  const el = document.querySelector<T>(selector)!;
  el.focus();
  return el;
}

describe("Undo and Redo", () => {
  it("act on the editor that has the focus", async () => {
    const [a, b] = editors(fakeEditor(), fakeEditor({ text: true }));
    await emit("menu:undo");
    await emit("menu:redo");
    expect(a.trigger).not.toHaveBeenCalled();
    expect(b.trigger.mock.calls).toEqual([
      ["menu", "undo", null],
      ["menu", "redo", null],
    ]);
    expect(document.execCommand).not.toHaveBeenCalled();
  });

  it("act on the text field that has the focus", () => {
    const [ed] = editors(fakeEditor());
    focused(`<input type="text" id="f">`, "#f");
    undoOrRedo("undo");
    focused(`<textarea id="f"></textarea>`, "#f");
    undoOrRedo("redo");
    // Monaco's find widget is a text field too.
    focused(`<div class="monaco-editor"><div class="find-widget"><textarea id="f"></textarea></div></div>`, "#f");
    undoOrRedo("undo");
    expect(vi.mocked(document.execCommand).mock.calls).toEqual([["undo"], ["redo"], ["undo"]]);
    expect(ed.trigger).not.toHaveBeenCalled();
  });

  it("leave alone the text areas Monaco and the terminal type through, and other inputs", () => {
    const [ed] = editors(fakeEditor({ text: true }));
    focused(`<div class="monaco-editor"><textarea class="inputarea" id="f"></textarea></div>`, "#f");
    undoOrRedo("undo");
    expect(ed.trigger).toHaveBeenCalledWith("menu", "undo", null);
    ed.text = false;
    focused(`<div class="xterm"><textarea class="xterm-helper-textarea" id="f"></textarea></div>`, "#f");
    undoOrRedo("undo");
    focused(`<input type="checkbox" id="f">`, "#f");
    undoOrRedo("undo");
    expect(document.execCommand).not.toHaveBeenCalled();
    expect(ed.trigger).toHaveBeenCalledOnce();
  });

  it("do nothing with nothing focused", () => {
    const [ed] = editors(fakeEditor());
    undoOrRedo("redo");
    expect(ed.trigger).not.toHaveBeenCalled();
    expect(document.execCommand).not.toHaveBeenCalled();
  });
});

describe("Find/Replace", () => {
  it("opens Find in the editor that has the focus", async () => {
    const [a, b] = editors(fakeEditor(), fakeEditor({ widget: true }));
    await emit("menu:find");
    expect(a.find.run).not.toHaveBeenCalled();
    expect(b.focus).toHaveBeenCalled();
    expect(b.find.run).toHaveBeenCalledOnce();
  });

  it("opens it in the editor that had the focus last while none has it", () => {
    const [a, b] = editors(fakeEditor(), fakeEditor());
    b.focusIt();
    find();
    expect(b.find.run).toHaveBeenCalledOnce();
    expect(a.find.run).not.toHaveBeenCalled();
  });

  it("opens it in an editor with a file when the one used last is gone", () => {
    const [old] = editors(fakeEditor());
    old.focusIt();
    old.disposeIt();
    const [empty, open] = editors(fakeEditor({ model: false }), fakeEditor());
    find();
    expect(old.find.run).not.toHaveBeenCalled();
    expect(empty.find.run).not.toHaveBeenCalled();
    expect(open.find.run).toHaveBeenCalledOnce();

    // Gone without being disposed first.
    open.focusIt();
    const [other] = editors(fakeEditor());
    find();
    expect(other.find.run).toHaveBeenCalledOnce();
  });

  it("does nothing without an editor", () => {
    editors(fakeEditor({ model: false }));
    expect(() => find()).not.toThrow();
  });

  it("does nothing in an editor without Find", () => {
    const [ed] = editors(fakeEditor({ text: true }));
    ed.getAction.mockReturnValue(null);
    expect(() => find()).not.toThrow();
  });
});

describe("what the Edit menu enables", () => {
  it("follows the undo history of the editor that has the focus", () => {
    const [ed] = editors(fakeEditor({ text: true }));
    expect(editState()).toEqual({ undo: false, redo: false, find: true });
    ed.model.undo = true;
    expect(editState()).toEqual({ undo: true, redo: false, find: true });
    ed.model.redo = true;
    ed.text = false;
    // Find/Replace still opens in the editor; there is nothing to undo without the focus.
    expect(editState()).toEqual({ undo: false, redo: false, find: true });
  });

  it("asks the page about a text field that has the focus", () => {
    editors(fakeEditor({ model: false }));
    focused(`<input id="f">`, "#f");
    vi.mocked(document.queryCommandEnabled).mockImplementation((c) => c === "undo");
    expect(editState()).toEqual({ undo: true, redo: false, find: false });
    vi.mocked(document.queryCommandEnabled).mockImplementation(() => {
      throw new Error("not supported");
    });
    expect(editState()).toEqual({ undo: true, redo: true, find: false });
  });

  it("enables nothing without an editor or a text field", () => {
    expect(editState()).toEqual({ undo: false, redo: false, find: false });
  });

  it("tells Go once things settle, and only when the state changed", async () => {
    vi.mocked(Windows.SetEditState).mockClear();
    const [ed] = editors(fakeEditor({ text: true }));
    ed.focusIt();
    ed.changeIt();
    await vi.waitFor(() => expect(Windows.SetEditState).toHaveBeenCalledOnce());
    expect(Windows.SetEditState).toHaveBeenLastCalledWith({ undo: false, redo: false, find: true });

    ed.changeIt(); // nothing new
    ed.model.undo = true;
    ed.changeIt();
    await vi.waitFor(() => expect(Windows.SetEditState).toHaveBeenCalledTimes(2));
    expect(Windows.SetEditState).toHaveBeenLastCalledWith({ undo: true, redo: false, find: true });
    reportEditState();
    await new Promise((r) => setTimeout(r, 10));
    expect(Windows.SetEditState).toHaveBeenCalledTimes(2);

    // The focus leaving for a text field, and the editor going.
    focused(`<input id="f">`, "#f");
    ed.disposeIt();
    state.editors = [];
    await vi.waitFor(() => expect(Windows.SetEditState).toHaveBeenCalledTimes(3));
    expect(Windows.SetEditState).toHaveBeenLastCalledWith({ undo: true, redo: true, find: false });
  });

  it("tries again after Go didn't answer", async () => {
    editors();
    document.body.innerHTML = "";
    reportEditState();
    await new Promise((r) => setTimeout(r, 10));
    vi.mocked(Windows.SetEditState).mockClear().mockRejectedValueOnce(new Error("no backend"));
    const [ed] = editors(fakeEditor({ text: true }));
    ed.changeIt();
    await vi.waitFor(() => expect(Windows.SetEditState).toHaveBeenCalledOnce());
    await new Promise((r) => setTimeout(r, 10));
    ed.changeIt();
    await vi.waitFor(() => expect(Windows.SetEditState).toHaveBeenCalledTimes(2));
  });
});
