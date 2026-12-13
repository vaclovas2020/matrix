import { openFromBlank, remoteConn, useApp } from "../store";
import { Icon, type IconName } from "./ui";

/** A blank tab: offers what to open in it, on the machine where the workspace is. */
export function BlankView({ tabKey }: { tabKey: string }) {
  const conn = useApp(remoteConn);
  const where = conn ? conn.label : "this Mac";
  const option = (icon: IconName, label: string, detail: string, what: "shell" | "claude", iconClass = "") => (
    <button
      type="button"
      onClick={() => void openFromBlank(tabKey, what)}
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
    <div className="absolute inset-0 grid place-items-center overflow-auto bg-app">
      <div className="flex w-80 flex-col gap-2">
        <h2 className="mb-2 text-center text-fg-muted">What do you want to open?</h2>
        {option("terminal", "New Terminal", `A shell on ${where}`, "shell")}
        {option("sparkle", "New Claude Code Session", `Claude Code on ${where}`, "claude", "text-orange-400")}
      </div>
    </div>
  );
}
