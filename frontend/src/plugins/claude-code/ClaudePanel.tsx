import { useCallback, useEffect, useRef, useState } from "react";
import { FS, errMsg, type ClaudeSession } from "../../api";
import { timeAgo } from "../../components/GitHistory";
import { Button, Icon, IconButton, SectionHeader } from "../../components/ui";
import type { MatrixPluginAPI } from "../api";
import { isClaudeTab, openClaude, removeAllClaudeSessions, removeClaudeSession, resumeClaude } from "./sessions";

/** Claude Code sessions of the open folder; a click continues one in a tab of the main area. */
export function ClaudePanel({ api }: { api: MatrixPluginAPI }) {
  const { connId, root, remote } = api.useWorkspace();
  const terms = api.useTerminals();
  // A session that ended has more in it, or was only just written: list them again.
  const running = terms.filter((t) => isClaudeTab(t) && !t.exited).length;
  // What the last listing gave, and for which folder.
  const [result, setResult] = useState<{ key: string; sessions?: ClaudeSession[]; error?: string } | null>(null);
  const request = useRef(0);
  const key = connId && root ? `${connId}:${root}` : null;

  const load = useCallback(async () => {
    const n = ++request.current;
    if (!connId || !root || !key) return;
    let next: NonNullable<typeof result>;
    try {
      next = { key, sessions: (await FS.ClaudeSessions(connId, root)) ?? [] };
    } catch (e) {
      next = { key, error: errMsg(e) };
    }
    // A later listing, or another folder's, replaces this one.
    if (n === request.current) setResult(next);
  }, [connId, root, key]);

  useEffect(() => void load(), [load, running]);

  // Another folder's sessions are never shown while this one's load.
  const current = result?.key === key ? result : null;
  const sessions = current?.sessions ?? null;
  const error = current?.error ?? null;

  const open = new Set(terms.filter((t) => t.session && !t.exited).map((t) => t.session));

  return (
    <>
      <SectionHeader
        actions={
          <>
            <IconButton
              icon="plus"
              title={remote ? "New Claude session on the remote host" : "New Claude session"}
              onClick={() => void openClaude(api, "editor")}
              disabled={!connId || !root}
            />
            <IconButton icon="refresh" title="Refresh" onClick={() => void load()} disabled={!connId || !root} />
            <IconButton
              icon="trash"
              title="Remove all sessions"
              onClick={async () => (await removeAllClaudeSessions(api)) && void load()}
              disabled={!connId || !sessions?.length}
            />
          </>
        }
      >
        Claude sessions
      </SectionHeader>
      {!root ? (
        <p className="px-3 text-fg-muted">Open a folder to see its Claude sessions.</p>
      ) : error ? (
        <div className="mx-3 flex flex-col items-start gap-2">
          <p className="text-danger select-text">{error}</p>
          <Button onClick={() => void load()}>Retry</Button>
        </div>
      ) : !sessions ? (
        connId && <p className="px-3 text-fg-muted">Loading…</p>
      ) : sessions.length === 0 ? (
        <p className="px-3 text-fg-muted">No Claude sessions in this folder yet.</p>
      ) : (
        <ul className="min-h-0 flex-1 overflow-auto pb-2">
          {sessions.map((s) => (
            <li key={s.id} className="group flex items-center pr-1 hover:bg-hover">
              <button
                type="button"
                title={s.title}
                onClick={() => void resumeClaude(api, s)}
                disabled={!connId}
                className="flex min-w-0 flex-1 items-center gap-2 py-1 pl-3 text-left disabled:opacity-50"
              >
                <Icon name="sparkle" className="size-3.5 text-orange-400" />
                <span className="min-w-0 flex-1 truncate">{s.title}</span>
                {open.has(s.id) && <span className="size-1.5 shrink-0 rounded-full bg-status" aria-label="Open" title="Open in a tab" />}
                <span className="shrink-0 text-[11px] text-fg-muted">{timeAgo(new Date(s.mtime * 1000))}</span>
              </button>
              <IconButton
                icon="trash"
                title="Remove session"
                className="invisible group-hover:visible focus-visible:visible"
                onClick={async () => (await removeClaudeSession(api, s)) && void load()}
                disabled={!connId}
              />
            </li>
          ))}
        </ul>
      )}
    </>
  );
}
