import { useCallback, useEffect, useMemo, useRef, useState, type MouseEvent } from "react";
import { Clipboard, Events } from "@wailsio/runtime";
import { FS, basename, dirname, errMsg, isInside, joinPath, type Drop, type Entry, type FileStatus, type GitStatus } from "../api";
import { refreshStatus, useGit } from "../git";
import { confirmDialog, fileDeleted, fileRenamed, isLocal, openFile, promptText, syncOpenFiles, toast, useApp } from "../store";
import { fileCode } from "./fileCodes";
import { fileIcon } from "./fileIcons";
import { Icon } from "./ui";

/** How often the open folders are listed again while the tree is visible, to show what other programs changed. */
export const TREE_REFRESH_MS = 3000;

interface Row {
  entry: Entry;
  depth: number;
  /** Ignored by git, itself or through a folder it is in. */
  ignored: boolean;
}

interface Menu {
  x: number;
  y: number;
  entry: Entry | null; // null = root/background
}

/** The status code to show for a changed file: a conflict, or else the change that tells most about it. */
function codeOf(f: FileStatus): string {
  if (f.conflict) return "!";
  if (f.worktree === "?") return "?";
  // A new path, even if it was edited since it was staged.
  if (f.index === "A" || f.index === "R" || f.index === "C") return f.index;
  return f.worktree || f.index;
}

/** For a folder: conflicts matter most, then changes to files git knows, then new files. */
const rank = (code: string) => (code === "!" ? 3 : code === "?" || code === "A" ? 1 : 2);
const folderCode = (code: string) => (code === "!" ? "!" : rank(code) === 1 ? "A" : "M");

/** Status codes by absolute path: of the changed files, and of the folders they are in. */
function decorations(git: GitStatus | null) {
  const files = new Map<string, string>();
  const folders = new Map<string, string>();
  if (!git?.repo) return { files, folders };
  for (const f of git.files ?? []) {
    const code = codeOf(f);
    let p = joinPath(git.root, f.path);
    files.set(p, code);
    while (p !== git.root && isInside(p, git.root)) {
      p = dirname(p);
      const had = folders.get(p);
      if (!had || rank(code) > rank(had)) folders.set(p, folderCode(code));
    }
  }
  return { files, folders };
}

const items = (n: number) => (n === 1 ? "1 item" : `${n} items`);

const sameEntries = (a: Entry[] | undefined, b: Entry[]) => !!a && JSON.stringify(a) === JSON.stringify(b);

/** Lazily-loaded directory tree of the open folder. Render with key={root} so it resets per folder. */
export function FileTree({ refreshKey }: { refreshKey: number }) {
  const conn = useApp((s) => s.conn);
  const root = useApp((s) => s.root)!;
  const active = useApp((s) => s.active);
  const git = useGit((s) => s.status);
  const visible = useApp((s) => s.sidebarOpen && s.sidebarView === "files");
  const [children, setChildren] = useState<Map<string, Entry[]>>(new Map());
  const [expanded, setExpanded] = useState<Set<string>>(new Set([root]));
  const [loading, setLoading] = useState<Set<string>>(new Set());
  const [menu, setMenu] = useState<Menu | null>(null);
  const [selected, setSelected] = useState<string | null>(null);
  // For loadTree, which mustn't change with every folder opened. Declared before the
  // effects that load the tree, so it's up to date when they run.
  const expandedRef = useRef(expanded);
  useEffect(() => {
    expandedRef.current = expanded;
  }, [expanded]);
  // What is shown, to tell whether a quiet reload found anything new.
  const childrenRef = useRef(children);
  useEffect(() => {
    childrenRef.current = children;
  }, [children]);

  /**
   * Lists a folder. A quiet load is one the user didn't ask for: it shows no progress or errors, and
   * keeps the tree as it is if nothing changed. Resolves with the entries, and whether they changed.
   */
  const load = useCallback(
    async (dir: string, quiet = false): Promise<[Entry[], boolean]> => {
      if (!conn) return [[], false];
      if (!quiet) setLoading((s) => new Set(s).add(dir));
      try {
        const list = (await FS.ListDir(conn.id, dir)) ?? [];
        const changed = !sameEntries(childrenRef.current.get(dir), list);
        if (changed || !quiet) setChildren((m) => new Map(m).set(dir, list));
        return [list, changed];
      } catch (e) {
        if (!quiet) toast(`${dir}: ${errMsg(e)}`, true);
        return [[], false];
      } finally {
        if (!quiet)
          setLoading((s) => {
            const n = new Set(s);
            n.delete(dir);
            return n;
          });
      }
    },
    [conn],
  );

  // Also reloads the expanded folders inside, as far as they still exist. Resolves with whether anything changed.
  const loadTree = useCallback(
    (dir: string, quiet = false): Promise<boolean> => {
      const walk = async (d: string): Promise<boolean> => {
        const [list, changed] = await load(d, quiet);
        const inner = await Promise.all(list.filter((e) => e.isDir && expandedRef.current.has(e.path)).map((e) => walk(e.path)));
        return changed || inner.includes(true);
      };
      return walk(dir);
    },
    [load],
  );

  // Initial load, refresh (explicit or after git changed files), and reconnect.
  useEffect(() => {
    void loadTree(root);
  }, [loadTree, root, refreshKey]);

  // Shows what other programs change, such as a build or git in a terminal: while the tree is visible, now and
  // then, and when the window gets the focus back. A change can be one git sees too.
  const wasVisible = useRef(visible);
  useEffect(() => {
    if (!visible) {
      wasVisible.current = false;
      return;
    }
    let timer: number | undefined;
    let stopped = false;
    let running = false;
    const reload = async () => {
      if (running || document.hidden) return;
      running = true;
      try {
        if ((await loadTree(root, true)) && !stopped) void refreshStatus();
      } finally {
        running = false;
      }
    };
    const tick = async () => {
      await reload();
      if (!stopped) timer = window.setTimeout(tick, TREE_REFRESH_MS);
    };
    const onFocus = () => void reload();
    // The tree was loaded when it was made, but not while it was hidden.
    if (wasVisible.current) timer = window.setTimeout(tick, TREE_REFRESH_MS);
    else void tick();
    wasVisible.current = true;
    window.addEventListener("focus", onFocus);
    return () => {
      stopped = true;
      window.clearTimeout(timer);
      window.removeEventListener("focus", onFocus);
    };
  }, [visible, loadTree, root]);

  const marks = useMemo(() => decorations(git), [git]);

  // Files dragged from Finder onto a folder are copied there, or uploaded to the remote host.
  useEffect(() => {
    const dropped = async ({ files, dir }: Drop) => {
      if (!conn || !files?.length || (dir !== root && !isInside(dir, root))) return;
      const local = isLocal(conn);
      try {
        const there = new Set(((await FS.ListDir(conn.id, dir)) ?? []).map((e) => e.name));
        // A file dropped on the folder it's in is left as it is.
        const clashes = files.filter((f) => there.has(basename(f)) && !(local && f === joinPath(dir, basename(f))));
        let replace = false;
        if (clashes.length) {
          const one = clashes.length === 1;
          const choice = await confirmDialog(
            one ? `Replace “${basename(clashes[0])}”?` : `Replace ${clashes.length} items?`,
            `${one ? "An item with this name is" : "Items with these names are"} already in “${basename(dir)}”. Replacing ${one ? "it" : "them"} can't be undone.`,
            [
              { id: "replace", label: "Replace", danger: true },
              { id: "skip", label: "Skip" },
              { id: "cancel", label: "Cancel", primary: true },
            ],
            clashes.map(basename).join("\n"),
          );
          if (choice !== "replace" && choice !== "skip") return;
          replace = choice === "replace";
        }
        if (!local) toast(`Uploading ${items(files.length)} to ${basename(dir)}…`);
        const copied = await FS.Import(conn.id, files, dir, replace);
        setExpanded((s) => new Set(s).add(dir));
        await load(dir);
        toast(copied ? `${local ? "Copied" : "Uploaded"} ${items(copied)} to ${basename(dir)}` : "Nothing was copied");
        if (replace) void syncOpenFiles(dir);
        void refreshStatus();
      } catch (e) {
        // What was copied before it failed is shown.
        void load(dir);
        toast(`Could not copy to ${basename(dir)}: ${errMsg(e)}`, true);
      }
    };
    return Events.On("files:dropped", (ev) => void dropped(ev.data as Drop));
  }, [conn, root, load]);

  const rows = useMemo(() => {
    const out: Row[] = [];
    const ignoredPaths = new Set(git?.ignored?.map((p) => joinPath(git.root, p)));
    const walk = (dir: string, depth: number, dirIgnored: boolean) => {
      for (const entry of children.get(dir) ?? []) {
        const ignored = dirIgnored || ignoredPaths.has(entry.path);
        out.push({ entry, depth, ignored });
        if (entry.isDir && expanded.has(entry.path)) walk(entry.path, depth + 1, ignored);
      }
    };
    // The open folder can be somewhere inside an ignored one.
    walk(root, 0, [...ignoredPaths].some((p) => p === root || isInside(root, p)));
    return out;
  }, [children, expanded, root, git]);

  function toggle(dir: string) {
    const opening = !expanded.has(dir);
    setExpanded((s) => {
      const n = new Set(s);
      if (opening) n.add(dir);
      else n.delete(dir);
      return n;
    });
    // What was loaded before is shown meanwhile, but may be outdated.
    if (opening) void loadTree(dir);
  }

  function onClick(entry: Entry) {
    setSelected(entry.path);
    if (entry.isDir) toggle(entry.path);
    else void openFile(entry.path);
  }

  function onContextMenu(e: MouseEvent, entry: Entry | null) {
    e.preventDefault();
    e.stopPropagation();
    if (entry) setSelected(entry.path);
    setMenu({ x: e.clientX, y: e.clientY, entry });
  }

  async function act(action: string, entry: Entry | null) {
    setMenu(null);
    if (!conn) return;
    const dir = entry ? (entry.isDir ? entry.path : dirname(entry.path)) : root;
    try {
      switch (action) {
        case "newFile":
        case "newFolder": {
          const name = await promptText(action === "newFile" ? "New file name" : "New folder name", "", { label: dir });
          if (!name) return;
          const p = joinPath(dir, name.trim());
          if (action === "newFile") await FS.CreateFile(conn.id, p);
          else await FS.Mkdir(conn.id, p);
          setExpanded((s) => new Set(s).add(dir));
          await load(dir);
          if (action === "newFile") void openFile(p);
          break;
        }
        case "rename": {
          if (!entry) return;
          const name = await promptText("Rename", entry.name);
          if (!name || name === entry.name) return;
          const to = joinPath(dirname(entry.path), name.trim());
          await FS.Rename(conn.id, entry.path, to);
          fileRenamed(entry.path, to);
          await load(dirname(entry.path));
          break;
        }
        case "delete": {
          if (!entry) return;
          const ok = await confirmDialog(
            `Delete ${entry.isDir ? "folder" : "file"}`,
            `Permanently delete “${entry.name}”${entry.isDir ? " and everything in it" : ""} on ${isLocal(conn) ? "this Mac" : "the remote host"}?`,
            [
              { id: "delete", label: "Delete", danger: true },
              { id: "cancel", label: "Cancel", primary: true },
            ],
            entry.path,
          );
          if (ok !== "delete") return;
          await FS.Delete(conn.id, entry.path);
          fileDeleted(entry.path);
          await load(dirname(entry.path));
          break;
        }
        case "copyPath":
          await Clipboard.SetText(entry ? entry.path : root);
          break;
        case "refresh":
          await load(dir);
          break;
      }
      if (action !== "copyPath") void refreshStatus();
    } catch (e) {
      toast(errMsg(e), true);
    }
  }

  return (
    <div
      className="relative min-h-full pb-6"
      data-file-drop-target={root}
      onContextMenu={(e) => onContextMenu(e, null)}
      onClick={() => setMenu(null)}
    >
      {loading.has(root) && !children.has(root) && <p className="px-4 py-1 text-fg-muted">Loading…</p>}
      {rows.map(({ entry, depth, ignored }) => {
        const isOpen = expanded.has(entry.path);
        const isActive = entry.path === active;
        const dimmed = ignored ? "opacity-50" : "";
        const code = (entry.isDir ? marks.folders : marks.files).get(entry.path);
        const mark = code ? fileCode(code) : null;
        return (
          <div
            key={entry.path}
            title={entry.path}
            // Files dropped on a file go next to it.
            data-file-drop-target={entry.isDir ? entry.path : dirname(entry.path)}
            onClick={() => onClick(entry)}
            onContextMenu={(e) => onContextMenu(e, entry)}
            style={{ paddingLeft: 8 + depth * 12 }}
            className={`flex h-[22px] cursor-pointer items-center gap-1 pr-2 whitespace-nowrap ${
              isActive ? "bg-selected" : selected === entry.path ? "bg-hover" : "hover:bg-hover"
            }`}
          >
            {entry.isDir ? (
              <Icon name={isOpen ? "chevronDown" : "chevronRight"} className="size-3.5 text-fg-muted" />
            ) : (
              <span className="w-3.5 shrink-0" />
            )}
            {entry.isDir ? (
              <Icon name="folder" className={`size-4 text-sky-500 ${dimmed}`} />
            ) : (
              <FileKindIcon name={entry.name} dimmed={dimmed} />
            )}
            <span className={`truncate ${entry.isSymlink ? "italic" : ""} ${mark?.color ?? ""} ${dimmed}`}>{entry.name}</span>
            <span className="ml-auto flex shrink-0 items-center gap-1 pl-1 text-[11px]">
              {entry.isDir && loading.has(entry.path) && <span className="text-fg-muted">…</span>}
              {mark && (
                <span
                  className={`w-3 text-center font-medium ${mark.color}`}
                  title={entry.isDir ? "Contains changes" : mark.label}
                  aria-label={entry.isDir ? "Contains changes" : mark.label}
                >
                  {entry.isDir ? "•" : mark.letter}
                </span>
              )}
            </span>
          </div>
        );
      })}

      {menu && <ContextMenu menu={menu} onAction={act} onClose={() => setMenu(null)} />}
    </div>
  );
}

function FileKindIcon({ name, dimmed }: { name: string; dimmed: string }) {
  const { icon, color } = fileIcon(name);
  return <Icon name={icon} data-icon={icon} className={`size-4 ${color} ${dimmed}`} />;
}

function ContextMenu({ menu, onAction, onClose }: { menu: Menu; onAction: (a: string, e: Entry | null) => void; onClose: () => void }) {
  useEffect(() => {
    const close = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    window.addEventListener("keydown", close);
    window.addEventListener("blur", onClose);
    return () => {
      window.removeEventListener("keydown", close);
      window.removeEventListener("blur", onClose);
    };
  }, [onClose]);

  type Item = readonly [action: string, label: string] | null;
  const entryItems: Item[] = menu.entry
    ? [
        ["rename", "Rename…"],
        ["delete", "Delete"],
        null,
      ]
    : [];
  const items: Item[] = [["newFile", "New File…"], ["newFolder", "New Folder…"], null, ...entryItems, ["copyPath", "Copy Path"], ["refresh", "Refresh"]];

  return (
    <>
      <div className="fixed inset-0 z-40" onClick={onClose} onContextMenu={(e) => (e.preventDefault(), onClose())} />
      <ul
        className="fixed z-50 min-w-44 rounded-md bg-panel-2 py-1 shadow-xl ring-1 ring-line"
        style={{ left: Math.min(menu.x, window.innerWidth - 190), top: Math.min(menu.y, window.innerHeight - 200) }}
        onClick={(e) => e.stopPropagation()}
      >
        {menu.entry && <li className="truncate px-3 pt-0.5 pb-1 text-[11px] text-fg-muted">{basename(menu.entry.path)}</li>}
        {items.map((it, i) =>
          it ? (
            <li key={it[0]}>
              <button
                className={`w-full px-3 py-1 text-left hover:bg-accent hover:text-white ${it[0] === "delete" ? "text-danger" : ""}`}
                onClick={() => onAction(it[0], menu.entry)}
              >
                {it[1]}
              </button>
            </li>
          ) : (
            <li key={`sep${i}`} className="my-1 h-px bg-line" />
          ),
        )}
      </ul>
    </>
  );
}
