import type { ReactNode } from "react";
import type { ResourceSample } from "../../api";
import type { MatrixPluginAPI } from "../api";
import { UsageChart } from "./UsageChart";
import { latest, useMonitor } from "./monitor";
import { formatMemory, formatPercent, formatUsed, memPercent } from "./sample";

/** The Resource Monitor tab: graphs of the CPU and memory in use, and the numbers behind them. */
export function MonitorPage({ api }: { api: MatrixPluginAPI }) {
  const { where } = api.useWorkspace();
  const machine = useMonitor((s) => s.machine);
  const samples = useMonitor((s) => s.samples);
  const error = useMonitor((s) => s.error);
  const now = useMonitor(latest);

  return (
    <div className="mx-auto flex max-w-3xl flex-col gap-8 px-6 py-8">
      <header>
        <h1 className="text-xl font-semibold">Resource Monitor</h1>
        <p className="text-fg-muted select-text">
          {machine === null ? "Disconnected. Reconnect to see how busy the host is." : `What is in use on ${where}`}
        </p>
      </header>
      {error && (
        <p role="alert" className="text-danger select-text">
          {error}
        </p>
      )}
      <Usage name="CPU" now={now && formatPercent(now.cpu)} detail={now && `${now.cores} ${now.cores === 1 ? "core" : "cores"}`}>
        <UsageChart name="CPU" samples={samples} value={cpu} />
      </Usage>
      <Usage name="Memory" now={now && formatPercent(memPercent(now))} detail={now && formatUsed(now)}>
        <UsageChart name="Memory" samples={samples} value={memPercent} detail={formatUsed} />
      </Usage>
      {now && (
        <dl className="grid grid-cols-[auto_1fr] gap-x-6 gap-y-1 text-[12px] select-text">
          <Row name="Load average" value={`${now.load.map((n) => n.toFixed(2)).join("  ")} (1, 5 and 15 minutes)`} />
          <Row name="Memory in use" value={formatMemory(now.memUsed, now.memTotal)} />
          <Row name="Memory available" value={formatMemory(now.memTotal - now.memUsed, now.memTotal)} />
          <Row name="Memory in total" value={formatMemory(now.memTotal, now.memTotal)} />
        </dl>
      )}
    </div>
  );
}

const cpu = (s: ResourceSample) => s.cpu;

/** A graph below its name and the value now, a dash without one. */
function Usage({ name, now, detail, children }: { name: string; now?: string; detail?: string; children: ReactNode }) {
  return (
    <section aria-label={name} className="flex flex-col gap-4">
      <div>
        <h2 className="text-fg-muted">{name}</h2>
        <p className="flex items-baseline gap-2 select-text">
          <span className="text-2xl font-semibold">{now ?? "–"}</span>
          {detail && <span className="text-fg-muted">{detail}</span>}
        </p>
      </div>
      {children}
    </section>
  );
}

function Row({ name, value }: { name: string; value: string }) {
  return (
    <>
      <dt className="text-fg-muted">{name}</dt>
      <dd className="whitespace-pre-wrap tabular-nums">{value}</dd>
    </>
  );
}
