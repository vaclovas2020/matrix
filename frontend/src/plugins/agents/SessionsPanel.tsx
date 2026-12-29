import { useCallback, useEffect, useRef, useState } from "react";
import { errMsg } from "../../api";
import { timeAgo } from "../../components/GitHistory";
import { Button, Icon, IconButton, SectionHeader } from "../../components/ui";
import type { MatrixPluginAPI } from "../api";
import type { Agent, AgentSession } from "./cli";

/** An agent's sessions of the open folder; a click continues one in a tab of the main area. */
export function SessionsPanel({ api, agent }: { api: MatrixPluginAPI; agent: Agent }) {
  const { connId, root, remote, where } = api.useWorkspace();
  const terms = api.useTerminals();
  // A session that ended has more in it, or was only just written: list them again.
  const running = terms.filter((t) => agent.isTab(t) && !t.exited).length;
  // What the last listing gave (null sessions: the agent isn't installed), and for which folder.
  const [result, setResult] = useState<{ key: string; sessions?: AgentSession[] | null; error?: string } | null>(null);
  const request = useRef(0);
  const key = connId && root ? `${connId}:${root}` : null;

  const load = useCallback(async () => {
    const n = ++request.current;
    if (!connId || !root || !key) return;
    let next: NonNullable<typeof result>;
    try {
      next = { key, sessions: await agent.list(api, connId, root) };
    } catch (e) {
      next = { key, error: errMsg(e) };
    }
    // A later listing, or another folder's, replaces this one.
    if (n === request.current) setResult(next);
  }, [api, agent, connId, root, key]);

  useEffect(() => void load(), [load, running]);

  // Another folder's sessions are never shown while this one's load.
  const current = result?.key === key ? result : null;
  const sessions = current?.sessions;
  const error = current?.error ?? null;

  const open = new Set(terms.filter((t) => t.session && !t.exited).map((t) => t.session));

  return (
    <>
      <SectionHeader
        actions={
          <>
            <IconButton
              icon="plus"
              title={`New ${agent.shortName} session${remote ? " on the remote host" : ""}`}
              onClick={() => void agent.open(api, "editor")}
              disabled={!connId || !root}
            />
            <IconButton icon="refresh" title="Refresh" onClick={() => void load()} disabled={!connId || !root} />
            <IconButton
              icon="trash"
              title="Remove all sessions"
              onClick={async () => (await agent.removeAll(api)) && void load()}
              disabled={!connId || !sessions?.length}
            />
          </>
        }
      >
        {agent.shortName} sessions
      </SectionHeader>
      {!root ? (
        <p className="px-3 text-fg-muted">Open a folder to see its {agent.shortName} sessions.</p>
      ) : error ? (
        <div className="mx-3 flex flex-col items-start gap-2">
          <p className="text-danger select-text">{error}</p>
          <Button onClick={() => void load()}>Retry</Button>
        </div>
      ) : sessions === null ? (
        <p className="px-3 text-fg-muted">
          {agent.name} isn't installed on {where}. Start a session to install it.
        </p>
      ) : !sessions ? (
        connId && <p className="px-3 text-fg-muted">Loading…</p>
      ) : sessions.length === 0 ? (
        <p className="px-3 text-fg-muted">No {agent.shortName} sessions in this folder yet.</p>
      ) : (
        <ul className="min-h-0 flex-1 overflow-auto pb-2">
          {sessions.map((s) => (
            <li key={s.id} className="group flex items-center pr-1 hover:bg-hover">
              <button
                type="button"
                title={s.title}
                onClick={() => void agent.resume(api, s)}
                disabled={!connId}
                className="flex min-w-0 flex-1 items-center gap-2 py-1 pl-3 text-left disabled:opacity-50"
              >
                <Icon name={agent.icon} className={`size-3.5 ${agent.iconClass}`} />
                <span className="min-w-0 flex-1 truncate">{s.title}</span>
                {open.has(s.id) && <span className="size-1.5 shrink-0 rounded-full bg-status" aria-label="Open" title="Open in a tab" />}
                <span className="shrink-0 text-[11px] text-fg-muted">{timeAgo(new Date(s.mtime * 1000))}</span>
              </button>
              <IconButton
                icon="trash"
                title="Remove session"
                className="invisible group-hover:visible focus-visible:visible"
                onClick={async () => (await agent.remove(api, s)) && void load()}
                disabled={!connId}
              />
            </li>
          ))}
        </ul>
      )}
    </>
  );
}
