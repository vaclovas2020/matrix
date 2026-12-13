import { useEffect, useState } from "react";
import { Git, basename, dirname, errMsg, joinPath, type Commit, type CommitFile, type GitStatus } from "../api";
import { diffKey, openDiff, openFile, useApp } from "../store";
import { fileCode } from "./fileCodes";
import { FileTypeIcon } from "./FileTypeIcon";
import { Icon, IconButton } from "./ui";

/** Commits loaded at first, and added by each "Show more". */
export const HISTORY_PAGE = 100;

const OPEN_KEY = "matrix.gitHistoryOpen";

/** Collapsible list of the commits that lead to HEAD, at the bottom of the git panel. */
export function GitHistory({ status }: { status: GitStatus }) {
  const conn = useApp((s) => s.conn);
  const [open, setOpen] = useState(() => localStorage.getItem(OPEN_KEY) === "1");
  const [limit, setLimit] = useState(HISTORY_PAGE);
  const [commits, setCommits] = useState<Commit[] | null>(null);
  const [hasMore, setHasMore] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [expanded, setExpanded] = useState<string | null>(null);

  // Read again whenever HEAD moves, or what is known about its upstream.
  const head = [status.root, status.branch, status.commit, status.upstream, status.ahead, status.behind].join("\0");
  useEffect(() => {
    if (!open || !conn) return;
    let stale = false;
    // One more than shown, to know whether there are more.
    Git.Log(conn.id, status.root, limit + 1).then(
      (list) => {
        if (stale) return;
        list ??= [];
        setCommits(list.slice(0, limit));
        setHasMore(list.length > limit);
        setError(null);
      },
      (e) => {
        if (!stale) setError(errMsg(e));
      },
    );
    return () => {
      stale = true;
    };
  }, [open, conn, status.root, head, limit]);

  function toggle() {
    localStorage.setItem(OPEN_KEY, open ? "0" : "1");
    setOpen(!open);
  }

  return (
    <div className={`flex flex-col border-t border-line ${open ? "h-2/5 min-h-28 shrink-0" : ""}`}>
      <button
        type="button"
        aria-expanded={open}
        onClick={toggle}
        className="flex h-8 shrink-0 items-center gap-1 px-2 text-[11px] font-semibold tracking-wide text-fg-muted uppercase hover:text-fg"
      >
        <Icon name={open ? "chevronDown" : "chevronRight"} className="size-3.5" />
        History
      </button>
      {open && (
        <div className="min-h-0 flex-1 overflow-auto pb-2">
          {error ? (
            <p className="mx-3 text-danger select-text">{error}</p>
          ) : !commits ? (
            <p className="px-3 text-fg-muted">Loading…</p>
          ) : !commits.length ? (
            <p className="px-3 text-fg-muted">No commits yet.</p>
          ) : (
            <ul>
              {commits.map((c) => (
                <CommitRow
                  key={c.hash}
                  commit={c}
                  root={status.root}
                  expanded={expanded === c.hash}
                  onToggle={() => setExpanded(expanded === c.hash ? null : c.hash)}
                />
              ))}
            </ul>
          )}
          {hasMore && !error && (
            <button type="button" className="px-3 py-1 text-accent hover:underline" onClick={() => setLimit(limit + HISTORY_PAGE)}>
              Show more
            </button>
          )}
        </div>
      )}
    </div>
  );
}

function CommitRow(props: { commit: Commit; root: string; expanded: boolean; onToggle: () => void }) {
  const { commit: c, root, expanded, onToggle } = props;
  const date = new Date(c.time * 1000);
  const refs = (c.refs ?? []).map((r) => r.replace(/^HEAD -> /, "").replace(/^tag: /, "")).filter((r) => r !== "HEAD");
  return (
    <li>
      <button
        type="button"
        aria-expanded={expanded}
        title={`${c.subject}\n${c.author} · ${date.toLocaleString()}\n${c.shortHash}`}
        onClick={onToggle}
        className={`flex h-[22px] w-full items-center gap-1.5 px-3 text-left whitespace-nowrap ${expanded ? "bg-selected" : "hover:bg-hover"}`}
      >
        <span className="min-w-0 flex-1 truncate">{c.subject}</span>
        {refs.length > 0 && (
          <span className="flex max-w-[40%] min-w-0 shrink gap-1 overflow-hidden">
            {refs.map((r) => (
              <span key={r} className="truncate rounded bg-status/15 px-1 text-[10px] leading-4 text-fg ring-1 ring-status/40">
                {r}
              </span>
            ))}
          </span>
        )}
        <span className="shrink-0 text-[11px] text-fg-muted">{timeAgo(date)}</span>
      </button>
      {expanded && (
        <div className="flex flex-col gap-1 bg-selected/40 px-3 pt-1 pb-2 text-[12px] select-text">
          <p className="font-medium break-words">{c.subject}</p>
          {c.body && <p className="whitespace-pre-wrap break-words text-fg-muted">{c.body}</p>}
          <p className="text-fg-muted" title={c.email}>
            {c.author} · {date.toLocaleString()}
          </p>
          <p className="font-mono text-[11px] text-fg-muted">{c.hash}</p>
        </div>
      )}
      {expanded && <CommitFiles commit={c} root={root} />}
    </li>
  );
}

/** Rows shown at most; a commit can change tens of thousands of files. */
const MAX_FILES = 500;

/** The files a commit changed. Clicking one shows how it changed. */
function CommitFiles({ commit, root }: { commit: Commit; root: string }) {
  const hash = commit.hash;
  const conn = useApp((s) => s.conn);
  const [files, setFiles] = useState<CommitFile[] | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!conn) return;
    let stale = false;
    Git.CommitFiles(conn.id, root, hash).then(
      (list) => {
        if (!stale) setFiles(list ?? []);
      },
      (e) => {
        if (!stale) setError(errMsg(e));
      },
    );
    return () => {
      stale = true;
    };
  }, [conn, root, hash]);

  if (error) return <p className="bg-selected/40 px-3 pb-2 text-danger select-text">{error}</p>;
  if (!files) return <p className="bg-selected/40 px-3 pb-2 text-fg-muted">Loading files…</p>;
  if (!files.length) return <p className="bg-selected/40 px-3 pb-2 text-fg-muted">No files changed.</p>;
  return (
    <ul aria-label="Changed files" className="bg-selected/40 pb-1">
      {files.slice(0, MAX_FILES).map((f) => (
        <CommitFileRow key={f.path} file={f} commit={commit} root={root} />
      ))}
      {files.length > MAX_FILES && <li className="px-3 py-1 text-fg-muted">…and {files.length - MAX_FILES} more</li>}
    </ul>
  );
}

function CommitFileRow({ file, commit, root }: { file: CommitFile; commit: Commit; root: string }) {
  const { label, color, letter } = fileCode(file.status);
  const folder = file.path.includes("/") ? dirname(file.path) : "";
  const deleted = file.status === "D";
  const binary = file.added < 0;
  const isActive = useApp((s) => s.active === diffKey(commit.hash, file.path));
  return (
    <li
      title={`${file.origPath ? `${file.origPath} → ` : ""}${file.path} — ${label}\nClick to see the changes`}
      onClick={() =>
        openDiff({
          root,
          file: { path: file.path, origPath: file.origPath, status: file.status },
          commit: { hash: commit.hash, shortHash: commit.shortHash, subject: commit.subject },
          staged: false,
        })
      }
      className={`group flex h-[22px] cursor-pointer items-center gap-1.5 pr-3 pl-6 whitespace-nowrap ${
        isActive ? "bg-selected" : "hover:bg-hover"
      }`}
    >
      <FileTypeIcon name={basename(file.path)} small />
      <span className={`max-w-[60%] shrink-0 truncate ${deleted ? "line-through" : ""}`}>{basename(file.path)}</span>
      <span className="min-w-0 flex-1 truncate text-[11px] text-fg-muted">{folder}</span>
      {!deleted && (
        <IconButton
          icon="file"
          title="Open the file as it is now"
          className="invisible size-5! group-hover:visible focus-visible:visible"
          onClick={(e) => {
            e.stopPropagation();
            void openFile(joinPath(root, file.path));
          }}
        />
      )}
      {binary ? (
        <span className="shrink-0 text-[11px] text-fg-muted">binary</span>
      ) : (
        <span className="shrink-0 font-mono text-[11px]">
          {file.added > 0 && <span className="text-green-700 dark:text-green-500">+{file.added}</span>}
          {file.added > 0 && file.deleted > 0 && " "}
          {file.deleted > 0 && <span className="text-danger">−{file.deleted}</span>}
        </span>
      )}
      <span className={`w-3 shrink-0 text-center font-mono text-[11px] font-semibold ${color}`}>{letter}</span>
    </li>
  );
}

const units: [Intl.RelativeTimeFormatUnit, number][] = [
  ["year", 365 * 24 * 3600],
  ["month", 30 * 24 * 3600],
  ["week", 7 * 24 * 3600],
  ["day", 24 * 3600],
  ["hour", 3600],
  ["minute", 60],
];

/** "3 days ago", "yesterday", "now". */
export function timeAgo(date: Date, now = Date.now()): string {
  const seconds = Math.round((date.getTime() - now) / 1000);
  const format = new Intl.RelativeTimeFormat("en", { numeric: "auto", style: "short" });
  for (const [unit, size] of units) {
    if (Math.abs(seconds) >= size) return format.format(Math.trunc(seconds / size), unit);
  }
  return format.format(0, "second");
}
