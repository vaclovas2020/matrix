// The language servers in the status bar: how many errors and warnings the open files have,
// an entry for a server that isn't installed or failed, which can be clicked to retry, and
// one for a ready server that can run in Docker too, which can be clicked to switch where it
// runs.
import { useMemo } from "react";
import { useApp } from "../store";
import { retry, useLanguageServers, type ServerStatus } from "./servers";

const stateLabels: Record<ServerStatus["state"], string> = {
  starting: "starting",
  ready: "ready",
  failed: "failed",
  missing: "not installed",
  stopped: "stopped",
};

/** A line of the tooltip about one server. */
export const describe = (s: ServerStatus) =>
  `${s.name} ${s.runtime === "docker" ? "in Docker " : ""}on ${s.where}: ${stateLabels[s.state]}${s.state === "failed" && s.error ? ` (${s.error})` : ""}`;

/** The tooltip of a server's entry, which says what clicking it does. */
function tooltip(s: ServerStatus) {
  if (s.state === "missing")
    return s.runtime === "docker" ? `${s.name} can't start in Docker on ${s.where}. Click to set it up.` : `${s.name} isn't installed on ${s.where}. Click to install it.`;
  if (s.state === "failed") return `${describe(s)}. Click to start it again.`;
  return `${describe(s)}. Click to run it ${s.runtime === "docker" ? `on ${s.where} itself` : "in Docker"}.`;
}

/** What a server's entry says. */
const label = (s: ServerStatus) => (s.state === "ready" ? `${s.name}${s.runtime === "docker" ? " · Docker" : ""}` : `${s.name}: ${stateLabels[s.state]}`);

export function LanguageStatus() {
  const servers = useLanguageServers((s) => s.servers);
  const problems = useLanguageServers((s) => s.problems);
  const files = useApp((s) => s.files);
  const { errors, warnings } = useMemo(() => {
    let errors = 0;
    let warnings = 0;
    for (const f of files)
      for (const n of Object.values(problems[f.path] ?? {})) {
        errors += n.errors;
        warnings += n.warnings;
      }
    return { errors, warnings };
  }, [files, problems]);
  const shown = servers.filter((s) => s.state === "missing" || s.state === "failed" || (s.state === "ready" && s.docker));
  return (
    <>
      {shown.map((s) => (
        <button
          key={s.key}
          type="button"
          className="flex items-center gap-1 hover:opacity-80"
          title={tooltip(s)}
          onClick={() => retry(s.key)}
        >
          {label(s)}
        </button>
      ))}
      {(errors > 0 || warnings > 0) && (
        <span className="flex items-center gap-2" title={servers.map(describe).join("\n")} aria-label={`${errors} errors, ${warnings} warnings`}>
          <span>⨯ {errors}</span>
          <span>⚠ {warnings}</span>
        </span>
      )}
    </>
  );
}
