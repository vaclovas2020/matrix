import { useCallback, useEffect, useMemo, useRef, useState, type MouseEvent } from "react";
import { Clipboard } from "@wailsio/runtime";
import { FS, basename, dirname, errMsg, isInside, joinPath, type Entry } from "../api";
import { refreshStatus, useGit } from "../git";
import { confirmDialog, fileDeleted, fileRenamed, isLocal, openFile, promptText, toast, useApp } from "../store";
import { Icon } from "./ui";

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

/** Lazily-loaded directory tree of the open folder. Render with key={root} so it resets per folder. */
export function FileTree({ refreshKey }: { refreshKey: number }) {
  const conn = useApp((s) => s.conn);
  const root = useApp((s) => s.root)!;
  const active = useApp((s) => s.active);
  const git = useGit((s) => s.status);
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

  const load = useCallback(
    async (dir: string): Promise<Entry[]> => {
      if (!conn) return [];
      setLoading((s) => new Set(s).add(dir));
      try {
        const list = (await FS.ListDir(conn.id, dir)) ?? [];
        setChildren((m) => new Map(m).set(dir, list));
        return list;
      } catch (e) {
        toast(`${dir}: ${errMsg(e)}`, true);
        return [];
      } finally {
        setLoading((s) => {
          const n = new Set(s);
          n.delete(dir);
          return n;
        });
      }
    },
    [conn],
  );

  // Also reloads the expanded folders inside, as far as they still exist.
  const loadTree = useCallback(
    (dir: string): Promise<void> => {
      const walk = async (d: string) => {
        for (const e of await load(d)) if (e.isDir && expandedRef.current.has(e.path)) void walk(e.path);
      };
      return walk(dir);
    },
    [load],
  );

  // Initial load, refresh (explicit or after git changed files), and reconnect.
  useEffect(() => {
    void loadTree(root);
  }, [loadTree, root, refreshKey]);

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
      onContextMenu={(e) => onContextMenu(e, null)}
      onClick={() => setMenu(null)}
    >
      {loading.has(root) && !children.has(root) && <p className="px-4 py-1 text-fg-muted">Loading…</p>}
      {rows.map(({ entry, depth, ignored }) => {
        const isOpen = expanded.has(entry.path);
        const isActive = entry.path === active;
        const dimmed = ignored ? "opacity-50" : "";
        return (
          <div
            key={entry.path}
            title={entry.path}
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
            <Icon name={entry.isDir ? "folder" : "file"} className={`size-4 ${entry.isDir ? "text-sky-500" : "text-fg-muted"} ${dimmed}`} />
            <span className={`truncate ${entry.isSymlink ? "italic" : ""} ${dimmed}`}>{entry.name}</span>
            {entry.isDir && loading.has(entry.path) && <span className="ml-auto text-[11px] text-fg-muted">…</span>}
          </div>
        );
      })}

      {menu && <ContextMenu menu={menu} onAction={act} onClose={() => setMenu(null)} />}
    </div>
  );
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
