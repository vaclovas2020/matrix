import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { Resources, type ResourceUsage } from "../../api";
import { useApp } from "../../store";
import { remote, target } from "../../test/fixtures";
import { linuxUsage, macSample, macUsage } from "../../test/resources";
import { emit } from "../../test/wails-runtime";
import { createAPI } from "../api";
import { INTERVAL_MS, RETRY_MS, latest, startMonitor, useMonitor } from "./monitor";

vi.mock("../../terminals");

const local = { ...remote, id: "local", label: "This Mac" };
const read = vi.mocked(Resources.Read);
const state = () => useMonitor.getState();
const pass = (ms: number) => vi.advanceTimersByTimeAsync(ms);
/** The machines asked so far. */
const asked = () => read.mock.calls.map(([machine]) => machine);

/** Leaves the next reading open; returns what ends it. */
function pending() {
  let resolve!: (u: ResourceUsage) => void;
  let reject!: (e: Error) => void;
  const answer = new Promise<ResourceUsage>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  read.mockReturnValueOnce(answer as ReturnType<typeof Resources.Read>);
  return { resolve, reject };
}

let stop = () => {};

/** Starts the monitor and lets the first reading come in. */
async function start() {
  stop = startMonitor(createAPI("resource-monitor", []));
  await pass(0);
}

beforeEach(() => {
  vi.useFakeTimers();
  read.mockReset().mockResolvedValue(macUsage());
  useApp.setState(useApp.getInitialState(), true);
});

afterEach(() => {
  stop();
  vi.restoreAllMocks();
  vi.useRealTimers();
});

it("asks for this Mac with nothing open, again and again", async () => {
  await start();
  expect(asked()).toEqual(["local"]);
  expect(state()).toEqual({ machine: "local", error: null, samples: [macSample()] });
  read.mockResolvedValue(macUsage(macSample(), macSample({ time: 5000, cpu: 9 })));
  await pass(INTERVAL_MS);
  expect(asked()).toEqual(["local", "local"]);
  expect(latest(state())).toMatchObject({ time: 5000, cpu: 9 });
  // Opening a folder here changes nothing about the machine.
  useApp.setState({ conn: local, root: "/src" });
  expect(state().samples).toHaveLength(2);
});

it("takes the readings other windows ask for, and asks for the next when they do", async () => {
  await start();
  await pass(INTERVAL_MS - 1);
  await emit("resources:usage", macUsage(macSample(), macSample({ time: 5000, cpu: 50 })));
  expect(latest(state())).toMatchObject({ cpu: 50 });
  await pass(INTERVAL_MS - 1);
  expect(read).toHaveBeenCalledOnce();
  await pass(1);
  expect(read).toHaveBeenCalledTimes(2);
  // Another window's machine is none of this one's business.
  await emit("resources:usage", linuxUsage());
  expect(latest(state())).toMatchObject({ cores: 12 });
});

it("knows the host by its name, as each window has its own connection to it", async () => {
  useApp.setState({ conn: remote, target, root: "/repo" });
  const first = pending();
  await start();
  // Not known yet, so this might be another machine.
  await emit("resources:usage", linuxUsage());
  expect(state().samples).toEqual([]);
  first.resolve(linuxUsage());
  await pass(0);
  expect(asked()).toEqual(["c1"]);
  await emit("resources:usage", linuxUsage({ samples: [macSample({ cores: 2, cpu: 77 })] }));
  expect(latest(state())).toMatchObject({ cpu: 77 });
});

it("waits for an answer before it asks again", async () => {
  const first = pending();
  await start();
  await pass(3 * INTERVAL_MS);
  expect(read).toHaveBeenCalledOnce();
  first.resolve(macUsage());
  await pass(INTERVAL_MS);
  expect(read).toHaveBeenCalledTimes(2);
});

it("asks for the SSH host once connected, and drops this Mac's readings", async () => {
  await start();
  const late = pending();
  await pass(INTERVAL_MS);
  read.mockResolvedValue(linuxUsage());
  useApp.setState({ conn: remote, target, root: null });
  expect(state()).toMatchObject({ machine: "c1", samples: [] });
  await pass(0);
  // This Mac's answer comes after the host's.
  late.resolve(macUsage());
  await emit("resources:usage", macUsage());
  await pass(0);
  expect(state().samples.map((s) => s.cores)).toEqual([2]);
  await pass(INTERVAL_MS);
  expect(asked()).toEqual(["local", "local", "c1", "c1"]);
});

it("also drops an error of the machine before", async () => {
  const late = pending();
  await start();
  read.mockResolvedValue(linuxUsage());
  useApp.setState({ conn: remote, target, root: "/repo" });
  await pass(0);
  late.reject(new Error("late"));
  await pass(0);
  expect(state()).toMatchObject({ machine: "c1", error: null });
});

it("asks for nothing after the connection dropped, until it is back", async () => {
  read.mockResolvedValue(linuxUsage());
  useApp.setState({ conn: remote, target, root: "/repo" });
  await start();
  useApp.setState({ conn: null });
  // Another window may still be connected to the host.
  await emit("resources:usage", linuxUsage());
  expect(state()).toEqual({ machine: null, samples: [], error: null });
  expect(latest(state())).toBeUndefined();
  await pass(10 * INTERVAL_MS);
  expect(read).toHaveBeenCalledOnce();
  useApp.setState({ conn: { ...remote, id: "c2" } });
  await pass(0);
  expect(asked()).toEqual(["c1", "c2"]);
});

it("doesn't ask while the window is hidden", async () => {
  const hidden = vi.spyOn(document, "hidden", "get").mockReturnValue(true);
  await start();
  await pass(5 * INTERVAL_MS);
  document.dispatchEvent(new Event("visibilitychange"));
  expect(read).not.toHaveBeenCalled();
  hidden.mockReturnValue(false);
  document.dispatchEvent(new Event("visibilitychange"));
  await pass(0);
  expect(read).toHaveBeenCalledOnce();
  // Shown again while it is asking already.
  document.dispatchEvent(new Event("visibilitychange"));
  await pass(0);
  expect(read).toHaveBeenCalledOnce();
  // Hidden again, it still takes what others ask for.
  hidden.mockReturnValue(true);
  await emit("resources:usage", macUsage(macSample({ cpu: 60 })));
  await pass(5 * INTERVAL_MS);
  expect(latest(state())).toMatchObject({ cpu: 60 });
  expect(read).toHaveBeenCalledOnce();
});

it("says why a reading failed, and tries again later", async () => {
  await start();
  read.mockRejectedValueOnce(new Error("sh took too long and was stopped"));
  await pass(INTERVAL_MS);
  expect(state()).toMatchObject({ error: "sh took too long and was stopped", samples: [{ cpu: 4 }] });
  expect(latest(state())).toBeUndefined();
  await pass(RETRY_MS - 1);
  expect(read).toHaveBeenCalledTimes(2);
  await pass(1);
  expect(state().error).toBeNull();
  expect(latest(state())).toMatchObject({ cpu: 4 });
});

it("gives up on a system that can't be read", async () => {
  read.mockResolvedValue({ machine: "local", samples: null, unsupported: "Not on FreeBSD." });
  await start();
  expect(state()).toMatchObject({ error: "Not on FreeBSD.", samples: [] });
  await pass(10 * RETRY_MS);
  expect(read).toHaveBeenCalledOnce();
});

it("stops with the plugin", async () => {
  await start();
  stop();
  await emit("resources:usage", macUsage());
  expect(state()).toEqual({ machine: null, samples: [], error: null });
  useApp.setState({ conn: remote, target, root: "/repo" });
  await pass(10 * INTERVAL_MS);
  expect(read).toHaveBeenCalledOnce();
});
