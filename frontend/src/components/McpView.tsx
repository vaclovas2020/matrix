import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { MCP, McpAgentState, errMsg, type McpAgent, type McpAgentStatus, type McpStatus, type McpTool } from "../api";
import { usePlugins } from "../plugins/host";
import { isLocal, toast, useApp } from "../store";
import { Button, Icon } from "./ui";

const CLI = "matrix-cli";

/**
 * The MCP Tools tab: matrix-cli, the MCP server that lets coding agents change files, on the
 * machine of the workspace. It is installed, and added to the agents there, from here.
 */
export function McpView() {
  const conn = useApp((s) => s.conn);
  const lost = useApp((s) => !s.conn && !!s.root);
  const host = useApp((s) => s.target?.host);
  return (
    <div className="absolute inset-0 overflow-auto bg-app">
      <div className="mx-auto flex max-w-3xl flex-col gap-6 px-8 py-8">
        {lost ? (
          <>
            <Header where={host ?? ""} />
            <p className="text-fg-muted">Disconnected from {host}. Reconnect to see the tools there.</p>
          </>
        ) : (
          // With nothing open, it is about this Mac. Another machine starts from scratch.
          <Machine key={conn?.id ?? "local"} connId={conn?.id ?? "local"} where={conn && !isLocal(conn) ? conn.label : "This Mac"} />
        )}
      </div>
    </div>
  );
}

function Header({ where, children }: { where: string; children?: ReactNode }) {
  return (
    <header className="flex flex-col gap-2">
      <div className="flex items-center gap-3">
        <Icon name="wrench" className="size-6 text-fg-muted" />
        <h1 className="text-xl text-fg">MCP Tools</h1>
        <span className="min-w-0 flex-1 truncate text-fg-muted">{where}</span>
        {children}
      </div>
      <p className="text-[12px] text-fg-muted">
        {CLI} gives coding agents tools to create, edit, move and delete files of the folder they run in, and only there. Matrix shows such
        changes as they are made.
      </p>
    </header>
  );
}

function Machine({ connId, where }: { connId: string; where: string }) {
  const plugins = usePlugins((s) => s.list);
  const [state, setState] = useState<{ status?: McpStatus; error?: string } | null>(null);
  const [busy, setBusy] = useState(false);
  // Changes when the agents are to be asked again.
  const [round, setRound] = useState(0);
  const request = useRef(0);

  const fetchStatus = useCallback(async () => {
    const n = ++request.current;
    let next: NonNullable<typeof state>;
    try {
      next = { status: await MCP.Status(connId) };
    } catch (e) {
      next = { error: errMsg(e) };
    }
    // A later look at the machine replaces this one.
    if (n === request.current) setState(next);
  }, [connId]);

  useEffect(() => void fetchStatus(), [fetchStatus]);

  const refresh = () => {
    setState(null);
    setRound((r) => r + 1);
    void fetchStatus();
  };

  const install = async (done: string) => {
    setBusy(true);
    try {
      const status = await MCP.Install(connId);
      request.current++;
      setState({ status });
      toast(`${done} ${CLI} ${status.version}.`);
    } catch (e) {
      toast(`Cannot install ${CLI}: ${errMsg(e)}`, true);
      // It may be there now, but not run.
      void fetchStatus();
    }
    setBusy(false);
  };

  const status = state?.status;
  // An agent has the id of its built-in plugin. Until the plugins are listed, all are shown.
  const disabled = new Set((plugins ?? []).filter((p) => !p.enabled).map((p) => p.id));
  const agents = (status?.agents ?? []).filter((a) => !disabled.has(a.id));
  return (
    <>
      <Header where={where}>
        <Button variant="secondary" onClick={refresh} disabled={!state || busy}>
          Refresh
        </Button>
      </Header>
      {state?.error !== undefined && (
        <div className="flex flex-col gap-2 rounded-md bg-panel-2 p-4 ring-1 ring-line">
          <p className="text-fg">Cannot look for {CLI} here.</p>
          <p className="text-[12px] text-fg-muted select-text">{state.error}</p>
        </div>
      )}
      {!state && <p className="text-fg-muted">Loading…</p>}
      {status && (
        <>
          <Section title="Server">
            <Program status={status} busy={busy} onInstall={(done) => void install(done)} />
          </Section>
          <Section title="Agents">
            {agents.length ? (
              <ul className="flex flex-col gap-2">
                {agents.map((a) => (
                  <AgentRow
                    key={a.id}
                    connId={connId}
                    agent={a}
                    installed={status.installed}
                    round={round}
                    onChanged={() => setRound((r) => r + 1)}
                  />
                ))}
              </ul>
            ) : (
              <p className="text-fg-muted">No agents are enabled. Enable their plugins on the Plugins page.</p>
            )}
          </Section>
          <Section title="Tools">
            {status.tools?.length ? (
              <ul className="flex flex-col gap-2">
                {status.tools.map((t) => (
                  <ToolRow key={t.name} tool={t} />
                ))}
              </ul>
            ) : (
              <p className="text-fg-muted">The tools are listed once {CLI} is installed.</p>
            )}
          </Section>
        </>
      )}
    </>
  );
}

function Section({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section aria-label={title}>
      <h2 className="mb-2 text-[11px] font-semibold tracking-wide text-fg-muted uppercase">{title}</h2>
      {children}
    </section>
  );
}

const rowClass = "flex items-center gap-3 rounded-md bg-panel-2 p-3 ring-1 ring-line";
const badgeClass = "rounded bg-hover px-1.5 text-[11px] text-fg-muted";

/** matrix-cli itself: whether it is installed, and the button that installs or updates it. */
function Program({ status: s, busy, onInstall }: { status: McpStatus; busy: boolean; onInstall: (done: string) => void }) {
  let action: { label: string; done: string; primary: boolean } | null = null;
  if (s.supported && s.available) {
    if (!s.installed) action = { label: "Install", done: "Installed", primary: true };
    else if (s.update && s.version) action = { label: `Update to ${s.available}`, done: "Updated to", primary: true };
    else action = { label: "Reinstall", done: "Reinstalled", primary: !!s.error };
  }
  return (
    <div className={rowClass}>
      <div className="flex min-w-0 flex-1 flex-col gap-0.5">
        <div className="flex items-baseline gap-2">
          <span className="font-medium text-fg">{CLI}</span>
          {s.version && <span className="text-[12px] text-fg-muted">{s.version}</span>}
          <span className={badgeClass}>{s.platform}</span>
        </div>
        <p className="truncate text-[12px] text-fg-muted select-text">{s.installed ? s.path : `Not installed. It goes in ${s.path}`}</p>
        {s.error && <p className="text-[12px] text-danger select-text">It doesn’t run: {s.error}</p>}
        {!s.supported && <p className="text-[12px] text-danger">There is no {CLI} for this system. It runs on macOS, and on Linux with an x86-64 or ARM64 processor.</p>}
        {s.supported && !s.available && <p className="text-[12px] text-fg-muted">This build of Matrix comes without {CLI}, so it can’t be installed from here.</p>}
      </div>
      {action && (
        <Button variant={action.primary ? "primary" : "secondary"} onClick={() => onInstall(action.done)} disabled={busy}>
          {busy ? "Installing…" : action.label}
        </Button>
      )}
    </div>
  );
}

interface AgentRowProps {
  connId: string;
  agent: McpAgent;
  installed: boolean;
  /** Changes when the agent is to be asked again. */
  round: number;
  /** Called when the agent's settings changed, which other agents may read too. */
  onChanged: () => void;
}

/** An agent, and whether it uses matrix-cli. Asking it takes a while, so each row does by itself. */
function AgentRow({ connId, agent: a, installed, round, onChanged }: AgentRowProps) {
  const [status, setStatus] = useState<McpAgentStatus | null>(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (!a.found) return;
    let live = true;
    MCP.AgentStatus(connId, a.id).then(
      (s) => {
        if (!live) return;
        setStatus(s);
        setError("");
        setBusy(false);
      },
      (e) => {
        if (!live) return;
        setStatus(null);
        setError(errMsg(e));
        setBusy(false);
      },
    );
    return () => {
      live = false;
    };
  }, [connId, a.id, a.found, round]);

  const state = status?.state;
  const added = state === McpAgentState.AgentAdded;
  const set = async (on: boolean) => {
    setBusy(true);
    try {
      await MCP.SetAgent(connId, a.id, on);
      // Its button stays off until the agent has said what it uses now.
      onChanged();
      toast(on ? `Added to ${a.name}. Sessions that are running need a restart.` : `Removed from ${a.name}.`);
    } catch (e) {
      toast(`Cannot ${on ? "add" : "remove"} ${CLI} ${on ? "to" : "from"} ${a.name}: ${errMsg(e)}`, true);
      setBusy(false);
    }
  };

  let note = "";
  if (!a.found) note = "Not installed here";
  else if (!state && !error) note = "Checking…";
  else if (added) note = `Uses ${CLI}`;
  else if (state === McpAgentState.AgentShared) note = `Uses ${CLI} from ${status?.source}, which ${a.name} reads too. Remove it there`;
  else if (state === McpAgentState.AgentOther) note = "Has another MCP server named matrix, so this one can’t be added";
  else if (state) note = installed ? `Doesn’t use ${CLI} yet` : `Install ${CLI} first`;

  return (
    <li className={rowClass}>
      <div className="flex min-w-0 flex-1 flex-col gap-0.5">
        <span className="font-medium text-fg">{a.name}</span>
        {note && <span className="text-[12px] text-fg-muted">{note}</span>}
        {error && <span className="text-[12px] text-danger select-text">{error}</span>}
      </div>
      {(added || state === McpAgentState.AgentAbsent) && (
        <Button
          variant={added ? "secondary" : "primary"}
          aria-label={added ? `Remove from ${a.name}` : `Add to ${a.name}`}
          onClick={() => void set(!added)}
          disabled={busy || (!added && !installed)}
        >
          {added ? "Remove" : "Add"}
        </Button>
      )}
    </li>
  );
}

function ToolRow({ tool: t }: { tool: McpTool }) {
  return (
    <li className={rowClass}>
      <div className="flex min-w-0 flex-1 flex-col gap-0.5">
        <div className="flex items-baseline gap-2">
          <span className="font-mono text-[12px] font-medium text-fg">{t.name}</span>
          {t.readOnly && <span className={badgeClass}>Read-only</span>}
          {t.destructive && <span className={badgeClass}>Can replace or delete</span>}
        </div>
        <p className="text-[12px] text-fg-muted">{t.description}</p>
      </div>
    </li>
  );
}
