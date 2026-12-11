import { useEffect, useEffectEvent, useState, type KeyboardEvent } from "react";
import { errMsg, type Branch } from "../api";
import { canPullFrom, canPushTo, createBranch, deleteBranch, deleteTag, fetchRemote, listBranches, pull, push, switchBranch, updateBranches, useGit } from "../git";
import { toast, useApp } from "../store";
import { Icon, inputClass } from "./ui";

/** Status bar item with the current branch; opens a list to switch to another one or a tag, or create a branch. */
export function BranchPicker() {
  const [open, setOpen] = useState(false);
  const connected = useApp((s) => !!s.conn);
  const status = useGit((s) => s.status);
  const error = useGit((s) => s.error);
  const busy = useGit((s) => s.busy);
  if (error || !status?.repo) return null;
  const name = status.branch || `${status.operation === "rebase" ? "Rebasing at" : "Detached at"} ${status.tag || status.commit}`;
  return (
    <div className="relative min-w-0">
      <button
        type="button"
        title={`${name} — Switch branch or tag`}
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

/** Status bar button that asks the remote for new commits and branches, without changing any files. */
export function FetchButton() {
  const connected = useApp((s) => !!s.conn);
  const status = useGit((s) => s.status);
  const error = useGit((s) => s.error);
  const busy = useGit((s) => s.busy);
  if (error || !status?.repo || !status.hasRemote) return null;
  const title = busy === "fetch" ? "Fetching…" : "Fetch from the remote";
  return (
    <button
      type="button"
      title={title}
      aria-label={title}
      disabled={!connected || !!busy}
      onClick={() => void fetchRemote()}
      className="flex shrink-0 items-center px-1 enabled:hover:opacity-80 disabled:opacity-60"
    >
      <Icon name="refresh" className={`size-3.5 ${busy === "fetch" ? "animate-spin" : ""}`} />
    </button>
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
  /** Key of the selected item, so that it stays selected when the list changes. Null = the first one. */
  const [selectedKey, setSelectedKey] = useState<string | null>(null);
  const close = useEffectEvent(onClose);

  useEffect(() => {
    // Show what is known right away, then what the remote has now.
    listBranches()
      .then((known) => {
        setBranches(known);
        // Offline or without access, what is known has to do. The Fetch button tells why.
        return updateBranches().then(setBranches, () => {});
      })
      .catch((e) => {
        toast(errMsg(e), true);
        close();
      });
    // Loaded once per opening.
  }, []);

  const typed = filter.trim();
  const newName = typed.replace(/\s+/g, "-");
  const matches = (branches ?? [])
    .filter((b) => (b.remote || b.tag || b.name !== current) && b.name.toLowerCase().includes(typed.toLowerCase()))
    .slice(0, 100);
  const exists = newName === current || !!branches?.some((b) => !b.remote && !b.tag && b.name === newName);
  const items: {
    key: string;
    label: string;
    icon: "branch" | "server" | "tag" | "plus";
    /** What the delete button calls it. */
    kind?: "branch" | "tag";
    run: () => Promise<void>;
    /** Set for tags and for local branches other than the default one, which can be deleted. */
    remove?: () => Promise<void>;
  }[] = [
    ...matches.map((b) => ({
      key: b.tag ? `tag:${b.name}` : `${b.remote}:${b.name}`,
      label: b.name,
      icon: b.tag ? ("tag" as const) : b.remote ? ("server" as const) : ("branch" as const),
      kind: b.tag ? ("tag" as const) : ("branch" as const),
      run: () => switchBranch(b),
      remove: b.tag ? () => deleteTag(b.name) : b.remote || b.default ? undefined : () => deleteBranch(b.name),
    })),
    ...(branches && newName && !exists
      ? [{ key: "new", label: `Create branch “${newName}”`, icon: "plus" as const, run: () => createBranch(newName) }]
      : []),
  ];
  const selected = Math.max(0, items.findIndex((item) => item.key === selectedKey));

  function pick(i: number) {
    const item = items[i];
    if (!item) return;
    onClose();
    void item.run();
  }

  function remove(i: number) {
    const item = items[i];
    if (!item?.remove) return;
    onClose();
    void item.remove();
  }

  function onKeyDown(e: KeyboardEvent) {
    const step = { ArrowDown: 1, ArrowUp: -1 }[e.key];
    if (step) setSelectedKey(items[Math.max(0, Math.min(items.length - 1, selected + step))]?.key ?? null);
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
            setSelectedKey(null);
          }}
          autoFocus
          spellCheck={false}
          autoCapitalize="off"
          autoCorrect="off"
        />
        <ul className="mt-1 max-h-72 overflow-auto">
          {items.map((item, i) => (
            <li
              key={item.key}
              ref={i === selected ? (el) => el?.scrollIntoView({ block: "nearest" }) : undefined}
              className={`group flex items-center rounded ${i === selected ? "bg-accent text-white" : "hover:bg-hover"}`}
            >
              <button
                type="button"
                title={item.label}
                className="flex min-w-0 flex-1 items-center gap-1.5 px-2 py-1 text-left"
                onClick={() => pick(i)}
              >
                <Icon name={item.icon} className="size-3.5 shrink-0 opacity-70" />
                <span className="truncate">{item.label}</span>
              </button>
              {item.remove && (
                <button
                  type="button"
                  title={`Delete ${item.kind} ${item.label}`}
                  aria-label={`Delete ${item.kind} ${item.label}`}
                  className={`mr-1 shrink-0 rounded p-0.5 opacity-0 group-hover:opacity-70 hover:!opacity-100 focus-visible:opacity-100 ${
                    i === selected ? "opacity-70 hover:bg-white/20" : "hover:bg-hover"
                  }`}
                  onClick={() => remove(i)}
                >
                  <Icon name="close" className="size-3.5" />
                </button>
              )}
            </li>
          ))}
          {!items.length && <li className="px-2 py-1 text-fg-muted">{branches ? "Type a name to create a branch." : "Loading…"}</li>}
        </ul>
      </div>
    </>
  );
}
