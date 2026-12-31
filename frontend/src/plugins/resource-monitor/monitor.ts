// Asks the workspace's machine every few seconds how busy it is, and keeps the last minutes.
import { create } from "zustand";
import { Shell, errMsg } from "../../api";
import { useApp } from "../../store";
import type { MatrixPluginAPI } from "../api";
import { SCRIPT, UnsupportedSystem, parseReading, type Reading } from "./sample";

/** The time between the end of one reading and the start of the next. Each takes a second itself. */
export const INTERVAL_MS = 3000;
/** The same after a reading that failed. */
export const RETRY_MS = 15_000;
/** How long the machine may take to answer. */
const TIMEOUT_MS = 10_000;
/** How far back the readings go. */
export const RANGE_MS = 5 * 60_000;

export interface Sample extends Reading {
  /** When it was read, in milliseconds. */
  time: number;
}

interface MonitorState {
  /** The connection of the machine that is asked, "local" for this Mac; null while disconnected. */
  machine: string | null;
  /** Oldest first. */
  samples: Sample[];
  /** Why the last reading failed, or null. */
  error: string | null;
}

export const useMonitor = create<MonitorState>(() => ({ machine: null, samples: [], error: null }));

/** The last reading; none when the machine can't be read now. */
export const latest = (s: MonitorState): Sample | undefined => (s.error ? undefined : s.samples[s.samples.length - 1]);

/**
 * The machine to ask: the workspace's, or this Mac with nothing open. None after a connection
 * dropped, as this Mac's numbers would pass for the host's.
 */
function machineOf(api: MatrixPluginAPI): string | null {
  const { connId, root } = api.workspace();
  return connId ?? (root === null ? "local" : null);
}

/** Starts asking; returns what stops it. A hidden window waits until it shows again. */
export function startMonitor(api: MatrixPluginAPI): () => void {
  let timer: number | undefined;
  let waiting = false;
  /** Changes with the machine, so an answer of the one before is dropped. */
  let turn = 0;

  const tick = async (mine: number, machine: string) => {
    waiting = document.hidden;
    if (waiting) return;
    let delay: number | null = INTERVAL_MS;
    try {
      const { stdout } = await Shell.Run(machine, { command: "sh", args: ["-c", SCRIPT], dir: "", stdin: "", timeoutMs: TIMEOUT_MS });
      if (mine !== turn) return;
      const time = Date.now();
      const sample = { ...parseReading(stdout), time };
      useMonitor.setState((s) => ({ samples: [...s.samples.filter((o) => o.time > time - RANGE_MS), sample], error: null }));
    } catch (e) {
      if (mine !== turn) return;
      useMonitor.setState({ error: errMsg(e) });
      // Another system won't become one that can be asked.
      delay = e instanceof UnsupportedSystem ? null : RETRY_MS;
    }
    if (delay !== null) timer = window.setTimeout(() => void tick(mine, machine), delay);
  };

  const begin = (machine: string | null) => {
    window.clearTimeout(timer);
    turn++;
    waiting = false;
    useMonitor.setState({ machine, samples: [], error: null });
    if (machine !== null) void tick(turn, machine);
  };

  const follow = () => {
    const machine = machineOf(api);
    if (machine !== useMonitor.getState().machine) begin(machine);
  };
  const onVisible = () => {
    const { machine } = useMonitor.getState();
    if (waiting && !document.hidden && machine !== null) void tick(turn, machine);
  };

  begin(machineOf(api));
  const unsubscribe = useApp.subscribe(follow);
  document.addEventListener("visibilitychange", onVisible);
  return () => {
    unsubscribe();
    document.removeEventListener("visibilitychange", onVisible);
    begin(null);
  };
}
