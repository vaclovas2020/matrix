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
