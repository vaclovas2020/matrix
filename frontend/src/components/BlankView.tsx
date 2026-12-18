import { labelText, useContributions } from "../plugins/registry";
import { openFromBlank, remoteConn, useApp, type NewSession } from "../store";
import { Icon, type IconSpec } from "./ui";

/** A blank tab: offers what to open in it. */
export function BlankView({ tabKey }: { tabKey: string }) {
  return (
    <div className="absolute inset-0 grid place-items-center overflow-auto bg-app">
      <div className="flex w-80 flex-col">
        <h2 className="mb-4 text-center text-fg-muted">What do you want to open?</h2>
        <NewSessionOptions onPick={(what) => void openFromBlank(tabKey, what)} />
      </div>
    </div>
  );
}

/**
 * New Terminal, and what plugins offer, such as a new Claude Code session, on the machine
 * where the workspace is: for a blank tab, and for the main area with no tabs.
 */
export function NewSessionOptions({ onPick }: { onPick: (what: NewSession) => void }) {
  const conn = useApp(remoteConn);
  const connId = useApp((s) => s.conn?.id ?? null);
  const root = useApp((s) => s.root);
  const options = useContributions((s) => s.sessionOptions);
  const where = conn ? conn.label : "this Mac";
  const ws = { connId, root, remote: !!conn, where };
  const option = (icon: IconSpec, label: string, detail: string, what: NewSession, iconClass = "") => (
    <button
      key={what}
      type="button"
      onClick={() => onPick(what)}
      className="flex w-full items-center gap-3 rounded-md bg-panel-2 px-4 py-3 text-left ring-1 ring-line hover:bg-hover"
    >
      <Icon name={icon} className={`size-5 ${iconClass}`} />
      <span className="flex flex-col">
        <span className="text-fg">{label}</span>
        <span className="text-[12px] text-fg-muted">{detail}</span>
      </span>
    </button>
  );
  return (
    <div className="flex w-full flex-col gap-2">
      {option("terminal", "New Terminal", `A shell on ${where}`, "shell")}
      {options.map((o) => option(o.icon ?? "terminal", o.label, labelText(o.detail, ws), o.id, o.iconClass))}
    </div>
  );
}
