// The Edit menu's Undo, Redo and Find/Replace. Go sends them to the window in front, which
// applies them to what has the focus there. Their shortcuts reach the menu only when the
// page doesn't handle the key itself: Monaco handles ⌘Z, ⇧⌘Z and ⌘F, so the menu acts on
// a picked item, and on a shortcut typed in a text field or with no editor focused.
// Which of them can act now is part of the window's menu state (see appmenu.ts).
import { Events } from "@wailsio/runtime";
import type * as Monaco from "monaco-editor";
import { monaco } from "./monaco-setup";

type Editor = Monaco.editor.ICodeEditor;

/** The editor that had the focus last, for Find/Replace while none has it. */
let lastFocused: Editor | null = null;

/** The editor whose text has the focus, if any. */
const focusedEditor = () => monaco.editor.getEditors().find((ed) => ed.hasTextFocus()) ?? null;

/**
 * The text field that has the focus, if any. The text areas that Monaco and the terminal
 * type through are not text fields: what they hold isn't what the user sees.
 */
function focusedField(): HTMLInputElement | HTMLTextAreaElement | null {
  const el = document.activeElement;
  if (!(el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement)) return null;
  if (el.closest(".monaco-editor .inputarea, .xterm")) return null;
  if (el instanceof HTMLInputElement && !["text", "search", "password", "url", "email", ""].includes(el.type)) return null;
  return el;
}

/** Whether the page can carry out an editing command in the focused field now. */
function fieldCan(command: "undo" | "redo") {
  try {
    return document.queryCommandEnabled(command);
  } catch {
    // Not supported: let the user try.
    return true;
  }
}

/** Undoes or redoes the last change in the text field or editor that has the focus. */
export function undoOrRedo(what: "undo" | "redo") {
  if (focusedField()) {
    // A field in Monaco's find widget too, which hasTextFocus doesn't count.
    document.execCommand(what);
    return;
  }
  focusedEditor()?.trigger("menu", what, null);
}

/** The editor Find/Replace opens in: the one with the focus, or else the one that had it last. */
function findTarget(): Editor | null {
  const editors = monaco.editor.getEditors();
  return (
    editors.find((e) => e.hasTextFocus() || e.hasWidgetFocus()) ??
    (lastFocused && editors.includes(lastFocused) ? lastFocused : null) ??
    editors.find((e) => e.getModel() !== null) ??
    null
  );
}

/** Opens Find in the editor that has the focus, or else the one that had it last. */
export function find() {
  const ed = findTarget();
  if (!ed) return;
  ed.focus();
  void ed.getAction("actions.find")?.run();
}

/** Which of Undo, Redo and Find/Replace this window can carry out now. */
export function editState() {
  const field = focusedField();
  const model = field ? null : focusedEditor()?.getModel();
  return {
    undo: field ? fieldCan("undo") : !!model?.canUndo(),
    redo: field ? fieldCan("redo") : !!model?.canRedo(),
    find: findTarget() !== null,
  };
}

/**
 * Calls onChange whenever what editState returns may have changed: the focus moving, text
 * changing in an editor or a field, an editor showing another file or going away.
 */
export function watchEdits(onChange: () => void) {
  monaco.editor.onDidCreateEditor((ed) => {
    ed.onDidFocusEditorWidget(onChange);
    ed.onDidBlurEditorWidget(onChange);
    ed.onDidChangeModel(onChange);
    ed.onDidChangeModelContent(onChange);
    ed.onDidDispose(onChange);
  });
  for (const type of ["focusin", "focusout", "input"]) document.addEventListener(type, onChange, true);
}

// Follows which editor had the focus last, from before the first one is made.
monaco.editor.onDidCreateEditor((ed) => {
  ed.onDidFocusEditorWidget(() => (lastFocused = ed));
  ed.onDidDispose(() => {
    if (lastFocused === ed) lastFocused = null;
  });
});

Events.On("menu:undo", () => undoOrRedo("undo"));
Events.On("menu:redo", () => undoOrRedo("redo"));
Events.On("menu:find", () => find());
