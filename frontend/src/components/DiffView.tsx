import { useEffect, useRef, useState } from "react";
import { errMsg, joinPath, type GitStatus } from "../api";
import * as diffs from "../diffs";
import { useGit } from "../git";
import { monaco } from "../monaco-setup";
import { openFile, useApp, type DiffTab } from "../store";
import { monacoTheme, useSystemDark } from "../theme";
import { fileCode } from "./fileCodes";
import { Icon } from "./ui";

const INLINE_KEY = "matrix.diffInline";

/** What a diff compares, in words. */
export const diffTitle = (tab: DiffTab) =>
  tab.commit
    ? `${tab.commit.shortHash} ${tab.commit.subject}`
    : tab.staged
      ? "Staged changes: last commit ↔ staged"
      : "Changes: staged ↔ working tree";

/** An uncommitted change as the status lists it now, which may differ from when its tab opened, e.g. once staged. */
function withCurrentStatus(tab: DiffTab, status: GitStatus | null): DiffTab {
  if (tab.commit || !status) return tab;
  const now = status.files?.find((f) => f.path === tab.file.path && !f.conflict);
  const code = now && (tab.staged ? now.index : now.worktree);
  // No longer listed: both sides have the file, and are the same.
  return { ...tab, file: { ...tab.file, status: code || "M", origPath: (tab.staged && now?.origPath) || "" } };
}

/** Read-only comparison of a file before and after a commit. */
export function DiffView({ tab }: { tab: DiffTab }) {
  const host = useRef<HTMLDivElement>(null);
  const editor = useRef<monaco.editor.IStandaloneDiffEditor | null>(null);
  const conn = useApp((s) => s.conn);
  // A change not committed yet is read again whenever the status is: after saving, staging, and from time to time.
  const status = useGit((s) => (tab.commit ? null : s.status));
  const dark = useSystemDark();
  const [inline, setInline] = useState(() => localStorage.getItem(INLINE_KEY) === "1");
  /** What happened to the diff of the tab with this key; another key means it is still loading. */
  const [result, setResult] = useState<{ key: string; notice?: string; error?: string } | null>(null);

  useEffect(() => {
    const ed = monaco.editor.createDiffEditor(host.current!, {
      readOnly: true,
      originalEditable: false,
      automaticLayout: true,
      renderSideBySide: localStorage.getItem(INLINE_KEY) !== "1",
      fontFamily: '"SF Mono", Menlo, Monaco, monospace',
      fontSize: 13,
      scrollBeyondLastLine: false,
      renderWhitespace: "selection",
      minimap: { enabled: false },
    });
    editor.current = ed;
    return () => {
      // The models belong to the tab, and outlive the editor.
      ed.setModel(null);
      ed.dispose();
      editor.current = null;
    };
  }, []);

  useEffect(() => {
    monaco.editor.setTheme(monacoTheme(dark));
  }, [dark]);

  useEffect(() => {
    editor.current?.updateOptions({ renderSideBySide: !inline });
  }, [inline]);

  useEffect(() => {
    if (!conn) return;
    let stale = false;
    diffs.load(withCurrentStatus(tab, status), conn.id, !tab.commit).then(
      (d) => {
        const ed = editor.current;
        if (stale || !ed) return;
        if (d.notice !== undefined) {
          ed.setModel(null);
          setResult({ key: tab.key, notice: d.notice });
          return;
        }
        ed.setModel({ original: d.original, modified: d.modified });
        setResult({ key: tab.key });
      },
      (e) => {
        if (!stale) setResult({ key: tab.key, error: errMsg(e) });
      },
    );
    return () => {
      stale = true;
    };
  }, [tab, conn, status]);

  const { label, color, letter } = fileCode(tab.file.status);
  const deleted = tab.file.status === "D";
  const message = result?.key !== tab.key ? "Loading…" : (result.error ?? result.notice);

  function toggleInline() {
    localStorage.setItem(INLINE_KEY, inline ? "0" : "1");
    setInline(!inline);
  }

  return (
    <div className="absolute inset-0 flex flex-col bg-app">
      <div className="flex h-8 shrink-0 items-center gap-2 border-b border-line px-3 text-[12px] whitespace-nowrap text-fg-muted">
        <span className={`font-mono text-[11px] font-semibold ${color}`} title={label}>
          {letter}
        </span>
        <span className="min-w-0 truncate text-fg" title={tab.file.path}>
          {tab.file.origPath ? `${tab.file.origPath} → ${tab.file.path}` : tab.file.path}
        </span>
        {tab.commit ? (
          <span className="min-w-0 flex-1 truncate" title={`${tab.commit.hash}\n${tab.commit.subject}`}>
            <span className="font-mono">{tab.commit.shortHash}</span> {tab.commit.subject}
          </span>
        ) : (
          <span className="min-w-0 flex-1 truncate">{diffTitle(tab)}</span>
        )}
        <button type="button" className="flex items-center gap-1 rounded px-1.5 py-0.5 hover:bg-hover hover:text-fg" onClick={toggleInline}>
          {inline ? "Side by Side" : "Inline"}
        </button>
        {!deleted && (
          <button
            type="button"
            title="Open the file as it is now"
            className="flex items-center gap-1 rounded px-1.5 py-0.5 hover:bg-hover hover:text-fg"
            onClick={() => void openFile(joinPath(tab.root, tab.file.path))}
          >
            <Icon name="file" className="size-3.5" />
            Open File
          </button>
        )}
      </div>
      <div className="relative min-h-0 flex-1">
        <div ref={host} className="absolute inset-0" />
        {message && (
          <div className={`absolute inset-0 grid place-items-center bg-app select-text ${result?.error ? "text-danger" : "text-fg-muted"}`}>
            {message}
          </div>
        )}
      </div>
    </div>
  );
}
