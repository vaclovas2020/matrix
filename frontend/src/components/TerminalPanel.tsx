import { useEffect, useRef, useState, type DragEvent } from "react";
import * as terminals from "../terminals";
import { PluginButton } from "../plugins/PluginButton";
import { useContributions } from "../plugins/registry";
import { closeTerminal, moveTerminal, newTerminal, remoteConn, toggleTerminal, useApp, type TermPlace, type TermTab } from "../store";
import { Icon, IconButton } from "./ui";

export function TerminalPanel() {
  const allTerms = useApp((s) => s.terms);
  const terms = allTerms.filter((t) => t.place === "panel");
  const activeTerm = useApp((s) => s.activeTerm);
  const conn = useApp(remoteConn);
  const [menuOpen, setMenuOpen] = useState(false);
  const buttons = useContributions((s) => s.terminalButtons);

  return (
    <div className="relative flex h-full flex-col bg-app">
      <div className="flex h-8 shrink-0 items-center border-b border-line bg-panel pr-1">
        <div className="flex min-w-0 flex-1 overflow-x-auto [&::-webkit-scrollbar]:h-0">
          {terms.map((t) => (
            <TermTabButton key={t.id} tab={t} active={t.id === activeTerm} />
          ))}
        </div>
        {buttons.map((b) => (
          <PluginButton
            key={b.id}
            item={b}
            className="no-drag mx-1 flex items-center gap-1 rounded px-2 py-0.5 text-[12px] text-fg-muted hover:bg-hover hover:text-fg"
            iconClass="size-3.5"
          />
        ))}
        <div className="relative">
          <IconButton icon="plus" title="New terminal" onClick={() => setMenuOpen((o) => !o)} />
          {menuOpen && (
            <>
              <div className="fixed inset-0 z-40" onClick={() => setMenuOpen(false)} />
              {/* Opens downward: the panel clips anything above its top edge. */}
              <ul className="absolute top-7 right-0 z-50 min-w-48 rounded-md bg-panel-2 py-1 shadow-xl ring-1 ring-line">
                <li>
                  <button
                    disabled={!conn}
                    className="w-full px-3 py-1 text-left hover:bg-accent hover:text-white disabled:opacity-40 disabled:hover:bg-transparent disabled:hover:text-fg"
                    onClick={() => {
                      setMenuOpen(false);
                      void newTerminal("remote");
                    }}
                  >
                    Remote shell{conn ? ` (${conn.label})` : ""}
                  </button>
                </li>
                <li>
                  <button
                    className="w-full px-3 py-1 text-left hover:bg-accent hover:text-white"
                    onClick={() => {
                      setMenuOpen(false);
                      void newTerminal("local");
                    }}
                  >
                    Local shell (this Mac)
                  </button>
                </li>
              </ul>
            </>
          )}
        </div>
        <IconButton icon="close" title="Hide panel (⌃`)" onClick={() => toggleTerminal(false)} />
      </div>
      <div className="relative min-h-0 flex-1">
        {terms.map((t) => (
          <TerminalView key={t.id} id={t.id} visible={t.id === activeTerm} />
        ))}
        {terms.length === 0 && (
          <div className="grid h-full place-items-center text-fg-muted">No terminals. Use + to open one.</div>
        )}
      </div>
      <TermDropZone place="panel" />
    </div>
  );
}

function TermTabButton({ tab, active }: { tab: TermTab; active: boolean }) {
  return (
    <div
      {...termDragProps(tab.id)}
      onClick={() => {
        useApp.setState({ activeTerm: tab.id });
        requestAnimationFrame(() => terminals.focus(tab.id));
      }}
      className={`group flex h-8 shrink-0 cursor-pointer items-center gap-1.5 border-b-2 pr-1 pl-3 text-[12px] ${
        active ? "border-status text-fg" : "border-transparent text-fg-muted hover:text-fg"
      }`}
    >
      <Icon name={tab.icon ?? "terminal"} className="size-3.5" />
      <span className={tab.exited ? "line-through opacity-60" : ""}>{tab.title}</span>
      <span className="text-[10px] text-fg-muted uppercase">{tab.kind === "local" ? "local" : ""}</span>
      <button
        className={`grid size-5 place-items-center rounded hover:bg-hover ${active ? "" : "invisible group-hover:visible"}`}
        title="Move to main area"
        onClick={(e) => {
          e.stopPropagation();
          moveTerminal(tab.id, "editor");
        }}
      >
        <Icon name="moveUp" className="size-3" />
      </button>
      <button
        className={`grid size-5 place-items-center rounded hover:bg-hover ${active ? "" : "invisible group-hover:visible"}`}
        title="Kill terminal"
        onClick={(e) => {
          e.stopPropagation();
          closeTerminal(tab.id);
        }}
      >
        <Icon name="close" className="size-3" />
      </button>
    </div>
  );
}

/** Makes a terminal's tab draggable to the other area. */
export function termDragProps(id: string) {
  return {
    draggable: true,
    onDragStart: (e: DragEvent) => {
      e.dataTransfer.effectAllowed = "move";
      e.dataTransfer.setData("text/plain", ""); // WebKit only starts drags that carry data
      // Deferred: changing the DOM inside dragstart can cancel the drag.
      setTimeout(() => useApp.setState({ draggingTerm: id }));
    },
    onDragEnd: () => setTimeout(() => useApp.setState({ draggingTerm: null })),
  };
}

/** Covers its (positioned) parent while a terminal tab from the other area is being dragged. */
export function TermDropZone({ place }: { place: TermPlace }) {
  const id = useApp((s) => (s.terms.some((t) => t.id === s.draggingTerm && t.place !== place) ? s.draggingTerm : null));
  // Which tab's drag is over the zone. Cleared once the drag ends, so the next one starts outside.
  const [overId, setOverId] = useState<string | null>(null);
  if (!id) {
    if (overId) setOverId(null);
    return null;
  }
  const over = overId === id;
  return (
    <div
      className={`absolute inset-0 z-50 ${over ? "bg-accent/20 ring-2 ring-accent ring-inset" : ""}`}
      onDragOver={(e) => {
        e.preventDefault();
        e.dataTransfer.dropEffect = "move";
        setOverId(id);
      }}
      onDragLeave={() => setOverId(null)}
      onDrop={(e) => {
        e.preventDefault();
        moveTerminal(id, place);
      }}
    />
  );
}

export function TerminalView({ id, visible }: { id: string; visible: boolean }) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => terminals.attach(id, ref.current!), [id]);
  useEffect(() => {
    if (visible) {
      terminals.fitSoon(id);
      requestAnimationFrame(() => terminals.focus(id));
    }
  }, [visible, id]);
  return <div ref={ref} className={`absolute inset-0 py-1 pl-2 ${visible ? "" : "invisible"}`} />;
}
