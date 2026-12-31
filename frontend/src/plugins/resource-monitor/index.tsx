// The built-in Resource Monitor plugin: the CPU and memory in use on the workspace's machine, in
// the status bar, and a page with graphs of them, which clicking either opens, as does a button
// in the bar at the left edge.
import type { PluginModule } from "../api";
import type { Workspace } from "../registry";
import { MonitorPage } from "./MonitorPage";
import { latest, startMonitor, useMonitor } from "./monitor";
import { formatPercent, formatUsed, memPercent } from "./sample";

const PAGE = "resource-monitor";

/** The tooltip of a status bar item. A folder without a connection is one whose host is gone. */
const title =
  (what: string) =>
  ({ connId, root, where }: Workspace) =>
    connId === null && root !== null ? `${what} in use: disconnected` : `${what} in use on ${where}. Click for graphs.`;

function CpuNow() {
  const now = useMonitor(latest);
  return (
    <span className="whitespace-nowrap tabular-nums">
      {/* As wide with one digit as with two, so the items next to it stay where they are. */}
      CPU <span className="inline-block min-w-[3.5ch] text-right">{now ? formatPercent(now.cpu) : "–"}</span>
    </span>
  );
}

function MemoryNow() {
  const now = useMonitor(latest);
  return (
    <span className="whitespace-nowrap tabular-nums">
      {/* A narrow window has room for the percentage only. */}
      RAM {now && <span className="max-[1100px]:hidden">{formatUsed(now)}</span>} {now ? formatPercent(memPercent(now)) : "–"}
    </span>
  );
}

const plugin: PluginModule = {
  activate(api) {
    const run = () => api.pages.open(PAGE);
    api.pages.register({ id: PAGE, title: "Resource Monitor", icon: "cpu", activityBar: true, render: () => <MonitorPage api={api} /> });
    api.statusBar.registerItem({ id: "cpu", label: "CPU", title: title("CPU"), icon: "cpu", render: () => <CpuNow />, run });
    api.statusBar.registerItem({ id: "memory", label: "RAM", title: title("Memory"), icon: "memory", render: () => <MemoryNow />, run });
    return startMonitor(api);
  },
};

export default plugin;
