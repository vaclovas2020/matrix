// Monaco models for open diff tabs, keyed by diffKey(). A commit's diff is read once per tab; an uncommitted
// one again whenever asked, updating the same models. Kept until the tab closes.
import { Git, type FileDiff } from "./api";
import { monaco } from "./monaco-setup";
import { diffSource, type DiffTab } from "./store";

/** What a diff tab shows: both sides of the file, or why it can't. */
export type LoadedDiff =
  | { original: monaco.editor.ITextModel; modified: monaco.editor.ITextModel; notice?: undefined }
  | { notice: string };

const loaded = new Map<string, Promise<LoadedDiff>>();

function read(tab: DiffTab, connId: string): Promise<FileDiff> {
  const { file, commit, staged, root } = tab;
  if (commit) return Git.CommitDiff(connId, root, commit.hash, { ...file, added: 0, deleted: 0 });
  const code = file.status;
  return Git.ChangeDiff(
    connId,
    root,
    { path: file.path, origPath: file.origPath, index: staged ? code : "", worktree: staged ? "" : code, conflict: false },
    staged,
  );
}

/** Loads a tab's diff, or with again, reads it again. */
export function load(tab: DiffTab, connId: string, again = false): Promise<LoadedDiff> {
  const cached = loaded.get(tab.key);
  if (cached && !again) return cached;
  const diff = read(tab, connId).then(async (d): Promise<LoadedDiff> => {
    const prev = await cached?.catch(() => null);
    const notice = d.binary
      ? "This is a binary file, with no text to compare."
      : d.tooLarge
        ? "This file is too large to compare."
        : null;
    if (prev && prev.notice === undefined) {
      if (notice === null) {
        // The same models, so that the editor keeps its place.
        update(prev.original, d.original);
        update(prev.modified, d.modified);
        return prev;
      }
      prev.original.dispose();
      prev.modified.dispose();
    }
    if (notice !== null) return { notice };
    // The path's extension tells Monaco the language.
    const model = (side: string, path: string, text: string) =>
      monaco.editor.createModel(text, undefined, monaco.Uri.from({ scheme: "diff", path: `/${diffSource(tab)}/${side}/${path}` }));
    return {
      original: model("original", tab.file.origPath || tab.file.path, d.original),
      modified: model("modified", tab.file.path, d.modified),
    };
  });
  loaded.set(tab.key, diff);
  diff.catch(() => {
    // Keep what was shown before; with nothing, read again next time.
    if (loaded.get(tab.key) !== diff) return;
    if (cached) loaded.set(tab.key, cached);
    else loaded.delete(tab.key);
  });
  return diff;
}

function update(model: monaco.editor.ITextModel, text: string) {
  if (model.getValue() !== text) model.setValue(text);
}

export function dispose(key: string) {
  const diff = loaded.get(key);
  loaded.delete(key);
  void diff?.then(
    (d) => {
      if (d.notice === undefined) {
        d.original.dispose();
        d.modified.dispose();
      }
    },
    () => {},
  );
}
