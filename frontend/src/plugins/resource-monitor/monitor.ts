// Has the workspace's machine read every few seconds, and keeps its readings of the last
// minutes. Go reads each machine once for all windows, so they show the same.
import { Events } from "@wailsio/runtime";
import { create } from "zustand";
import { AppEvents, Resources, errMsg, type ResourceSample, type ResourceUsage } from "../../api";
import { useApp } from "../../store";
import type { MatrixPluginAPI } from "../api";

/** The time between getting one reading and asking for the next. Each takes a second itself. */
export const INTERVAL_MS = 3000;
/** The same after a reading that failed. */
export const RETRY_MS = 15_000;
/** How far back the readings go (see keepFor in Go). */
export const RANGE_MS = 5 * 60_000;

interface MonitorState {
  /** The connection of the machine that is asked, "local" for this Mac; null while disconnected. */
  machine: string | null;
  /** Oldest first. */
  samples: ResourceSample[];
  /** Why the last reading failed, or null. */
  error: string | null;
}

export const useMonitor = create<MonitorState>(() => ({ machine: null, samples: [], error: null }));

/** The last reading; none when the machine can't be read now. */
export const latest = (s: MonitorState): ResourceSample | undefined => (s.error ? undefined : s.samples[s.samples.length - 1]);

/**
 * The machine to ask: the workspace's, or this Mac with nothing open. None after a connection
 * dropped, as this Mac's numbers would pass for the host's.
 */
function machineOf(api: MatrixPluginAPI): string | null {
  const { connId, root } = api.workspace();
  return connId ?? (root === null ? "local" : null);
}

/**
 * Starts asking; returns what stops it. A hidden window doesn't ask until it shows again, but
 * takes the readings other windows ask for.
 */
export function startMonitor(api: MatrixPluginAPI): () => void {
  let timer: number | undefined;
  let waiting = false;
  /** Changes with the machine, so an answer of the one before is dropped. */
  let turn = 0;
  /** What Go calls the machine: the same in every window, unlike the connection. */
  let name: string | null = null;

  const tick = async (machine: string) => {
    waiting = document.hidden;
    if (waiting) return;
    const mine = turn;
    try {
      const usage = await Resources.Read(machine);
      if (mine !== turn) return;
      name = usage.machine;
      // Another system won't become one that can be read, so this doesn't ask again.
      if (usage.unsupported) useMonitor.setState({ error: usage.unsupported });
      else take(usage);
    } catch (e) {
      if (mine !== turn) return;
      useMonitor.setState({ error: errMsg(e) });
      next(RETRY_MS);
    }
  };

  const next = (delay: number) => {
    const { machine } = useMonitor.getState();
    window.clearTimeout(timer);
    if (machine !== null) timer = window.setTimeout(() => void tick(machine), delay);
  };

  /** Shows the readings, whichever window asked for them. All windows then ask for the next at one time. */
  const take = (usage: ResourceUsage) => {
    useMonitor.setState({ samples: usage.samples ?? [], error: null });
    next(INTERVAL_MS);
  };

  const begin = (machine: string | null) => {
    window.clearTimeout(timer);
    turn++;
    waiting = false;
    name = null;
    useMonitor.setState({ machine, samples: [], error: null });
    if (machine !== null) void tick(machine);
  };

  const follow = () => {
    const machine = machineOf(api);
    if (machine !== useMonitor.getState().machine) begin(machine);
  };
  const onVisible = () => {
    const { machine } = useMonitor.getState();
    if (waiting && !document.hidden && machine !== null) void tick(machine);
  };

  begin(machineOf(api));
  const offUsage = Events.On(AppEvents.ResourcesUsage, (ev) => {
    if (ev.data.machine === name) take(ev.data);
  });
  const unsubscribe = useApp.subscribe(follow);
  document.addEventListener("visibilitychange", onVisible);
  return () => {
    offUsage();
    unsubscribe();
    document.removeEventListener("visibilitychange", onVisible);
    begin(null);
  };
}
