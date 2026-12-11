import { useEffect, useState, type KeyboardEvent } from "react";
import { basename, dirname, errMsg, joinPath, type Branch, type FileStatus, type GitStatus } from "../api";
import {
  changedFiles,
  commit,
  conflictedFiles,
  createBranch,
  listBranches,
  pull,
  push,
  refreshStatus,
  stage,
  stagedFiles,
  switchBranch,
  unstage,
  useGit,
} from "../git";
import { openFile, toast, useApp } from "../store";
import { Button, Icon, IconButton, SectionHeader, inputClass } from "./ui";

/** How often the status is read again while the panel is visible, to notice outside changes. */
const REFRESH_MS = 5000;

/** Rows shown per group; a forgotten .gitignore can list tens of thousands of files. */
const MAX_ROWS = 500;

export function GitPanel() {
  const conn = useApp((s) => s.conn);
  const root = useApp((s) => s.root);
  const visible = useApp((s) => s.sidebarOpen);
  // Changes whenever a file is saved.
  const saves = useApp((s) => s.files.map((f) => f.mtime).join());
  const status = useGit((s) => s.status);
  const error = useGit((s) => s.error);

  useEffect(() => {
    if (!visible || !conn || !root) return;
    let timer: number | undefined;
    let stopped = false;
    const tick = async () => {
      if (!document.hidden) await refreshStatus();
      if (!stopped) timer = window.setTimeout(tick, REFRESH_MS);
    };
    void tick();
    return () => {
      stopped = true;
      window.clearTimeout(timer);
    };
  }, [visible, conn, root, saves]);

  return (
    <>
      <SectionHeader
        actions={<IconButton icon="refresh" title="Refresh" onClick={() => void refreshStatus()} disabled={!conn || !root} />}
      >
        <span title={status?.root}>Git{status?.repo ? `: ${basename(status.root)}` : ""}</span>
      </SectionHeader>
      {!root ? (
        <p className="px-3 text-fg-muted">Open a folder to use Git.</p>
      ) : error ? (
        <p className="mx-3 text-danger select-text">{error}</p>
      ) : !status ? (
        conn && <p className="px-3 text-fg-muted">Loading…</p>
      ) : !status.repo ? (
        <p className="px-3 text-fg-muted">This folder is not in a Git repository.</p>
      ) : (
        <Repository status={status} />
      )}
    </>
  );
}

function Repository({ status }: { status: GitStatus }) {
  const connected = useApp((s) => !!s.conn);
  const busy = useGit((s) => s.busy);
  const message = useGit((s) => s.message);
  const conflicts = conflictedFiles(status);
  const staged = stagedFiles(status);
  const changed = changedFiles(status);
  const ready = connected && !busy;
  const merging = status.operation === "merge";
  const rebasing = status.operation === "rebase";

  const canCommit =
    ready && !rebasing && conflicts.length === 0 && (merging || (message.trim() !== "" && staged.length + changed.length > 0));
  const canPull = ready && !status.operation && !!status.upstream;
  const canPush = ready && !!status.branch && !!status.commit && (!status.upstream || status.ahead > 0);

  return (
    <>
      <div className="flex flex-col gap-2 px-3 pb-3">
        <BranchPicker status={status} disabled={!ready || !!status.operation} />
        <div className="flex gap-2">
          <Button
            className="flex-1 truncate"
            disabled={!canPull}
            onClick={() => void pull()}
            title={status.upstream ? `Pull from ${status.upstream}` : "This branch is not on the remote yet"}
          >
            {busy === "pull" ? "Pulling…" : `Pull${status.behind ? ` ↓${status.behind}` : ""}`}
          </Button>
          <Button
            className="flex-1 truncate"
            disabled={!canPush}
            onClick={() => void push()}
            title={!status.upstream ? "Create this branch on the remote" : status.ahead ? `Push to ${status.upstream}` : "Nothing to push"}
          >
            {busy === "push" ? "Pushing…" : !status.upstream ? "Publish" : `Push${status.ahead ? ` ↑${status.ahead}` : ""}`}
          </Button>
        </div>
        {merging && (
          <p className="rounded bg-status/10 p-2 ring-1 ring-status/40">
            {conflicts.length
              ? "The merge has conflicts. Edit the files below, stage them, then commit."
              : "Commit to finish the merge. Without a message, Git’s own is used."}
          </p>
        )}
        {rebasing && (
          <p className="rounded bg-status/10 p-2 ring-1 ring-status/40">
            A rebase is in progress. Resolve and stage the files, then run <code className="select-text">git rebase --continue</code> in a
            terminal.
          </p>
        )}
        <textarea
          className={`${inputClass} resize-none`}
          rows={3}
          placeholder="Commit message (⌘↩ to commit)"
          value={message}
          onChange={(e) => useGit.setState({ message: e.target.value })}
          onKeyDown={(e) => {
            if (e.key !== "Enter" || !e.metaKey) return;
            e.preventDefault();
            if (canCommit) void commit();
          }}
        />
        <Button
          variant="primary"
          disabled={!canCommit}
          onClick={() => void commit()}
          title={staged.length || merging ? "Commit the staged files" : "Nothing is staged, so every change is committed"}
        >
          {busy === "commit" ? "Committing…" : staged.length || merging || !changed.length ? "Commit" : "Commit All"}
        </Button>
      </div>

      <div className="min-h-0 flex-1 overflow-auto pb-6">
        <FileGroup title="Conflicts" files={conflicts} root={status.root} />
        <FileGroup title="Staged" files={staged} root={status.root} staged onAll={ready ? () => void unstage() : undefined} />
        <FileGroup
          title="Changes"
          files={changed}
          root={status.root}
          // Staging everything would also mark the conflicts as resolved.
          onAll={ready && !conflicts.length ? () => void stage() : undefined}
        />
        {!status.files?.length && <p className="px-3 text-fg-muted">No changes.</p>}
      </div>
    </>
  );
}

function FileGroup(props: { title: string; files: FileStatus[]; root: string; staged?: boolean; onAll?: () => void }) {
  const { title, files, root, staged = false, onAll } = props;
  if (!files.length) return null;
  return (
    <section className="mb-2">
      <SectionHeader
        actions={onAll && <IconButton icon={staged ? "minus" : "plus"} title={staged ? "Unstage all" : "Stage all"} onClick={onAll} />}
      >
        {title} ({files.length})
      </SectionHeader>
      {files.slice(0, MAX_ROWS).map((f) => (
        <FileRow key={f.path} file={f} root={root} staged={staged} />
      ))}
      {files.length > MAX_ROWS && <p className="px-3 py-1 text-fg-muted">…and {files.length - MAX_ROWS} more</p>}
    </section>
  );
}

const green = "text-green-700 dark:text-green-500";
const amber = "text-amber-700 dark:text-amber-400";
const codes: Record<string, { label: string; color: string; letter?: string }> = {
  "?": { label: "Untracked", color: green, letter: "U" },
  A: { label: "Added", color: green },
  M: { label: "Modified", color: amber },
  T: { label: "Type changed", color: amber },
  D: { label: "Deleted", color: "text-danger" },
  R: { label: "Renamed", color: "text-sky-600 dark:text-sky-400" },
  C: { label: "Copied", color: "text-sky-600 dark:text-sky-400" },
  "!": { label: "Conflict", color: "text-danger" },
};

function FileRow({ file, root, staged }: { file: FileStatus; root: string; staged: boolean }) {
  const ready = useApp((s) => !!s.conn) && !useGit((s) => s.busy);
  const isActive = useApp((s) => s.active === joinPath(root, file.path));
  const code = file.conflict ? "!" : staged ? file.index : file.worktree;
  const { label, color, letter = code } = codes[code] ?? { label: code, color: "text-fg-muted" };
  const folder = file.path.includes("/") ? dirname(file.path) : "";
  const gone = file.worktree === "D" || (file.index === "D" && !file.worktree);
  return (
    <div
      title={`${file.origPath ? `${file.origPath} → ` : ""}${file.path} — ${label}`}
      onClick={() => {
        if (!gone) void openFile(joinPath(root, file.path));
      }}
      className={`group flex h-[22px] items-center gap-1.5 pr-2 pl-3 whitespace-nowrap ${gone ? "" : "cursor-pointer"} ${
        isActive ? "bg-selected" : "hover:bg-hover"
      }`}
    >
      <span className={`max-w-[70%] shrink-0 truncate ${gone ? "line-through" : ""}`}>{basename(file.path)}</span>
      <span className="min-w-0 flex-1 truncate text-[11px] text-fg-muted">{folder}</span>
      <IconButton
        icon={staged ? "minus" : "plus"}
        title={staged ? "Unstage" : file.conflict ? "Mark as resolved" : "Stage"}
        className="invisible size-5! group-hover:visible focus-visible:visible"
        disabled={!ready}
        onClick={(e) => {
          e.stopPropagation();
          void (staged ? unstage(file) : stage(file));
        }}
      />
      <span className={`w-3 shrink-0 text-center font-mono text-[11px] font-semibold ${color}`}>{letter}</span>
    </div>
  );
}

/** Shows the current branch; opens a list to switch to another one or create it. */
function BranchPicker({ status, disabled }: { status: GitStatus; disabled: boolean }) {
  const [open, setOpen] = useState(false);
  const switching = useGit((s) => s.busy === "switch");
  const name = status.branch || `${status.operation === "rebase" ? "Rebasing at" : "Detached at"} ${status.commit}`;
  return (
    <div className="relative">
      <button
        type="button"
        title="Switch branch"
        aria-expanded={open}
        disabled={disabled}
        onClick={() => setOpen(!open)}
        className="flex w-full items-center gap-1.5 rounded bg-panel-2 px-2 py-1 text-left ring-1 ring-line hover:bg-hover disabled:opacity-60"
      >
        <Icon name="branch" className="size-3.5 text-fg-muted" />
        <span className="min-w-0 flex-1 truncate">{switching ? "Switching…" : name}</span>
        <Icon name="chevronDown" className="size-3.5 text-fg-muted" />
      </button>
      {open && <BranchMenu current={status.branch} onClose={() => setOpen(false)} />}
    </div>
  );
}

function BranchMenu({ current, onClose }: { current: string; onClose: () => void }) {
  const [branches, setBranches] = useState<Branch[] | null>(null);
  const [filter, setFilter] = useState("");
  const [index, setIndex] = useState(0);

  useEffect(() => {
    listBranches()
      .then(setBranches)
      .catch((e) => {
        toast(errMsg(e), true);
        onClose();
      });
    // Loaded once per opening.
  }, []);

  const typed = filter.trim();
  const newName = typed.replace(/\s+/g, "-");
  const matches = (branches ?? [])
    .filter((b) => (b.remote || b.name !== current) && b.name.toLowerCase().includes(typed.toLowerCase()))
    .slice(0, 100);
  const exists = newName === current || !!branches?.some((b) => !b.remote && b.name === newName);
  const items: { key: string; label: string; icon: "branch" | "server" | "plus"; run: () => Promise<void> }[] = [
    ...matches.map((b) => ({
      key: `${b.remote}:${b.name}`,
      label: b.name,
      icon: b.remote ? ("server" as const) : ("branch" as const),
      run: () => switchBranch(b),
    })),
    ...(branches && newName && !exists
      ? [{ key: "new", label: `Create branch “${newName}”`, icon: "plus" as const, run: () => createBranch(newName) }]
      : []),
  ];
  const selected = Math.min(index, items.length - 1);

  function pick(i: number) {
    const item = items[i];
    if (!item) return;
    onClose();
    void item.run();
  }

  function onKeyDown(e: KeyboardEvent) {
    const step = { ArrowDown: 1, ArrowUp: -1 }[e.key];
    if (step) setIndex(Math.max(0, Math.min(items.length - 1, selected + step)));
    else if (e.key === "Enter") pick(selected);
    else if (e.key === "Escape") onClose();
    else return;
    e.preventDefault();
  }

  return (
    <>
      <div className="fixed inset-0 z-40" onClick={onClose} />
      <div className="absolute inset-x-0 top-full z-50 mt-1 rounded-md bg-panel-2 p-1 shadow-xl ring-1 ring-line" onKeyDown={onKeyDown}>
        <input
          className={inputClass}
          placeholder="Find or create a branch"
          value={filter}
          onChange={(e) => {
            setFilter(e.target.value);
            setIndex(0);
          }}
          autoFocus
          spellCheck={false}
          autoCapitalize="off"
          autoCorrect="off"
        />
        <ul className="mt-1 max-h-72 overflow-auto">
          {items.map((item, i) => (
            <li key={item.key} ref={i === selected ? (el) => el?.scrollIntoView({ block: "nearest" }) : undefined}>
              <button
                type="button"
                title={item.label}
                className={`flex w-full items-center gap-1.5 rounded px-2 py-1 text-left ${i === selected ? "bg-accent text-white" : "hover:bg-hover"}`}
                onClick={() => pick(i)}
              >
                <Icon name={item.icon} className="size-3.5 opacity-70" />
                <span className="truncate">{item.label}</span>
              </button>
            </li>
          ))}
          {!items.length && <li className="px-2 py-1 text-fg-muted">{branches ? "Type a name to create a branch." : "Loading…"}</li>}
        </ul>
      </div>
    </>
  );
}
