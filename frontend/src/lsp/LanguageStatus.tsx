// The language servers in the status bar: how many errors and warnings the open files have,
// and an entry for a server that isn't installed or failed, which can be clicked to retry.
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
export const describe = (s: ServerStatus) => `${s.name} on ${s.where}: ${stateLabels[s.state]}${s.state === "failed" && s.error ? ` (${s.error})` : ""}`;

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
  const trouble = servers.filter((s) => s.state === "missing" || s.state === "failed");
  return (
    <>
      {trouble.map((s) => (
        <button
          key={s.key}
          type="button"
          className="flex items-center gap-1 hover:opacity-80"
          title={s.state === "missing" ? `${s.name} isn't installed on ${s.where}. Click to install it.` : `${describe(s)}. Click to start it again.`}
          onClick={() => retry(s.key)}
        >
          {s.name}: {stateLabels[s.state]}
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
