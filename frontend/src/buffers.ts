// Monaco text models for open files, keyed by remote path. Each model keeps its own undo
// history; dirty state is derived from Monaco's alternative version id so undoing back to
// the saved text clears the dirty marker.
import { monaco } from "./monaco-setup";

interface Buffer {
  model: monaco.editor.ITextModel;
  savedVersion: number;
  sub: monaco.IDisposable;
  viewState: monaco.editor.ICodeEditorViewState | null;
}

const buffers = new Map<string, Buffer>();

const uriFor = (path: string) => monaco.Uri.from({ scheme: "remote", path });

/** Lets go of a model at the file's address that isn't its buffer, such as a preview of a definition. */
function freeAddress(path: string) {
  const model = monaco.editor.getModel(uriFor(path));
  if (model && buffers.get(path)?.model !== model) model.dispose();
}

/** Called when a file was saved, e.g. to tell its language server. */
const savedListeners = new Set<(path: string) => void>();

/** Calls `listener` with the path of each file saved. Returns what stops it. */
export function onSaved(listener: (path: string) => void) {
  savedListeners.add(listener);
  return () => void savedListeners.delete(listener);
}

/** Where to put the cursor once a file's editor shows, as after going to a definition. */
let reveal: { path: string; range: monaco.IRange; until: number } | null = null;

/** How long a place to reveal waits for its file to open. */
const REVEAL_WAIT = 10_000;

/** Puts the cursor on `range` the next time the file at `path` is shown, if that is soon. */
export function revealWhenShown(path: string, range: monaco.IRange) {
  reveal = { path, range, until: Date.now() + REVEAL_WAIT };
}

/** The place to put the cursor in the file now shown, if one waits for it. */
export function takeReveal(path: string): monaco.IRange | null {
  if (!reveal || reveal.path !== path) return null;
  const { range, until } = reveal;
  reveal = null;
  return Date.now() <= until ? range : null;
}

function attach(path: string, model: monaco.editor.ITextModel, onDirty: (dirty: boolean) => void, savedVersion: number) {
  const buf: Buffer = {
    model,
    savedVersion,
    viewState: null,
    sub: model.onDidChangeContent(() => onDirty(model.getAlternativeVersionId() !== buf.savedVersion)),
  };
  buffers.set(path, buf);
  return buf;
}

export function create(path: string, content: string, onDirty: (dirty: boolean) => void) {
  dispose(path);
  freeAddress(path);
  // Language is inferred from the file name/extension registered by Monaco's languages.
  const model = monaco.editor.createModel(content, undefined, uriFor(path));
  model.setEOL(content.includes("\r\n") ? monaco.editor.EndOfLineSequence.CRLF : monaco.editor.EndOfLineSequence.LF);
  attach(path, model, onDirty, model.getAlternativeVersionId());
}

export function get(path: string) {
  return buffers.get(path);
}

export function snapshot(path: string) {
  const b = buffers.get(path);
  if (!b) throw new Error(`no buffer for ${path}`);
  return { content: b.model.getValue(), version: b.model.getAlternativeVersionId() };
}

export function markSaved(path: string, version: number) {
  const b = buffers.get(path);
  if (!b) return;
  b.savedVersion = version;
  for (const listener of savedListeners) listener(path);
}

export function isDirty(path: string) {
  const b = buffers.get(path);
  return !!b && b.model.getAlternativeVersionId() !== b.savedVersion;
}

export function replaceContent(path: string, content: string) {
  const b = buffers.get(path);
  if (!b) return;
  b.model.pushEditOperations([], [{ range: b.model.getFullModelRange(), text: content }], () => null);
  b.model.pushStackElement();
  b.savedVersion = b.model.getAlternativeVersionId();
}

export function rename(oldPath: string, newPath: string, onDirty: (dirty: boolean) => void) {
  const b = buffers.get(oldPath);
  if (!b) return;
  freeAddress(newPath);
  const model = monaco.editor.createModel(b.model.getValue(), undefined, uriFor(newPath));
  const wasDirty = b.model.getAlternativeVersionId() !== b.savedVersion;
  dispose(oldPath);
  const nb = attach(newPath, model, onDirty, model.getAlternativeVersionId());
  if (wasDirty) nb.savedVersion = -1;
}

export function dispose(path: string) {
  const b = buffers.get(path);
  if (!b) return;
  b.sub.dispose();
  b.model.dispose();
  buffers.delete(path);
}
