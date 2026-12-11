import { useEffect, useState, type KeyboardEvent } from "react";
import { errMsg, type Branch } from "../api";
import { canPullFrom, canPushTo, createBranch, listBranches, pull, push, switchBranch, useGit } from "../git";
import { toast, useApp } from "../store";
import { Icon, inputClass } from "./ui";

/** Status bar item with the current branch; opens a list to switch to another one or create it. */
export function BranchPicker() {
  const [open, setOpen] = useState(false);
  const connected = useApp((s) => !!s.conn);
  const status = useGit((s) => s.status);
  const error = useGit((s) => s.error);
  const busy = useGit((s) => s.busy);
  if (error || !status?.repo) return null;
  const name = status.branch || `${status.operation === "rebase" ? "Rebasing at" : "Detached at"} ${status.commit}`;
  return (
    <div className="relative min-w-0">
      <button
        type="button"
        title={`${name} — Switch branch`}
        aria-expanded={open}
        disabled={!connected || !!busy || !!status.operation}
        onClick={() => setOpen(!open)}
        className="flex max-w-60 items-center gap-1 enabled:hover:opacity-80 disabled:opacity-60"
      >
        <Icon name="branch" className="size-3.5" />
        <span className="truncate">{busy === "switch" ? "Switching…" : name}</span>
      </button>
      {open && <BranchMenu current={status.branch} onClose={() => setOpen(false)} />}
    </div>
  );
}

/** Status bar button that pulls the current branch, with the number of commits it is behind. */
export function PullButton() {
  const connected = useApp((s) => !!s.conn);
  const status = useGit((s) => s.status);
  const error = useGit((s) => s.error);
  const busy = useGit((s) => s.busy);
  if (error || !status?.repo) return null;
  const title = busy === "pull" ? "Pulling…" : status.upstream ? `Pull from ${status.upstream}` : "This branch is not on the remote yet";
  return (
    <button
      type="button"
      title={title}
      aria-label={title}
      disabled={!connected || !!busy || !canPullFrom(status)}
      onClick={() => void pull()}
      className="flex shrink-0 items-center gap-0.5 px-1 enabled:hover:opacity-80 disabled:opacity-60"
    >
      <Icon name="pull" className={`size-3.5 ${busy === "pull" ? "animate-pulse" : ""}`} />
      {status.behind > 0 && status.behind}
    </button>
  );
}

/** Status bar button that pushes the current branch. Only shown if that's possible. */
export function PushButton() {
  const connected = useApp((s) => !!s.conn);
  const status = useGit((s) => s.status);
  const error = useGit((s) => s.error);
  const busy = useGit((s) => s.busy);
  if (!connected || error || !status?.repo || !canPushTo(status)) return null;
  const title = busy === "push" ? "Pushing…" : status.upstream ? `Push to ${status.upstream}` : "Create this branch on the remote";
  return (
    <button
      type="button"
      title={title}
      aria-label={title}
      disabled={!!busy}
      onClick={() => void push()}
      className="flex shrink-0 items-center gap-0.5 px-1 enabled:hover:opacity-80 disabled:opacity-60"
    >
      <Icon name="push" className={`size-3.5 ${busy === "push" ? "animate-pulse" : ""}`} />
      {status.ahead > 0 && status.ahead}
    </button>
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
      <div
        className="absolute bottom-full left-0 z-50 mb-1 w-72 rounded-md bg-panel-2 p-1 text-[13px] text-fg shadow-xl ring-1 ring-line"
        onKeyDown={onKeyDown}
      >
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
