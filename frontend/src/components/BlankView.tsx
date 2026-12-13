import { openFromBlank, remoteConn, useApp, type NewSession } from "../store";
import { Icon, type IconName } from "./ui";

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
 * New Terminal and New Claude Code Session, on the machine where the workspace is: for a
 * blank tab, and for the main area with no tabs.
 */
export function NewSessionOptions({ onPick }: { onPick: (what: NewSession) => void }) {
  const conn = useApp(remoteConn);
  const where = conn ? conn.label : "this Mac";
  const option = (icon: IconName, label: string, detail: string, what: NewSession, iconClass = "") => (
    <button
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
      {option("sparkle", "New Claude Code Session", `Claude Code on ${where}`, "claude", "text-orange-400")}
    </div>
  );
}
