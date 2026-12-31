import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { Shell, type ExecResult } from "../../api";
import { useApp } from "../../store";
import { remote, target } from "../../test/fixtures";
import { linux, mac } from "../../test/resources";
import { createAPI } from "../api";
import { INTERVAL_MS, RANGE_MS, RETRY_MS, latest, startMonitor, useMonitor } from "./monitor";
import { SCRIPT } from "./sample";

vi.mock("../../terminals");

const local = { ...remote, id: "local", label: "This Mac" };
const says = (stdout: string): ExecResult => ({ code: 0, stdout, stderr: "" });
const run = vi.mocked(Shell.Run);
const state = () => useMonitor.getState();
const pass = (ms: number) => vi.advanceTimersByTimeAsync(ms);
/** The machines asked so far. */
const asked = () => run.mock.calls.map(([machine]) => machine);

let stop = () => {};

/** Starts the monitor and lets the first reading come in. */
async function start() {
  stop = startMonitor(createAPI("resource-monitor", []));
  await pass(0);
}

beforeEach(() => {
  vi.useFakeTimers();
  run.mockReset().mockResolvedValue(says(mac()));
  useApp.setState(useApp.getInitialState(), true);
});

afterEach(() => {
  stop();
  vi.restoreAllMocks();
  vi.useRealTimers();
});

it("asks this Mac with nothing open, again and again", async () => {
  await start();
  expect(run).toHaveBeenCalledExactlyOnceWith("local", { command: "sh", args: ["-c", SCRIPT], dir: "", stdin: "", timeoutMs: 10_000 });
  expect(state()).toMatchObject({ machine: "local", error: null, samples: [{ cpu: 4, cores: 12, time: Date.now() }] });
  await pass(INTERVAL_MS);
  expect(run).toHaveBeenCalledTimes(2);
  expect(state().samples).toHaveLength(2);
  // Opening a folder here changes nothing about the machine.
  useApp.setState({ conn: local, root: "/src" });
  expect(state().samples).toHaveLength(2);
});

it("waits for an answer before it asks again", async () => {
  let answer!: (r: ExecResult) => void;
  run.mockReturnValueOnce(new Promise<ExecResult>((resolve) => (answer = resolve)) as ReturnType<typeof Shell.Run>);
  await start();
  await pass(3 * INTERVAL_MS);
  expect(run).toHaveBeenCalledOnce();
  answer(says(mac()));
  await pass(INTERVAL_MS);
  expect(run).toHaveBeenCalledTimes(2);
});

it("asks the SSH host once connected, and drops this Mac's readings", async () => {
  let late!: (r: ExecResult) => void;
  await start();
  run.mockReturnValueOnce(new Promise<ExecResult>((resolve) => (late = resolve)) as ReturnType<typeof Shell.Run>);
  await pass(INTERVAL_MS);
  run.mockResolvedValue(says(linux));
  useApp.setState({ conn: remote, target, root: null });
  expect(state()).toMatchObject({ machine: "c1", samples: [] });
  await pass(0);
  // This Mac's answer comes after the host's.
  late(says(mac()));
  await pass(0);
  expect(state().samples.map((s) => s.cores)).toEqual([2]);
  await pass(INTERVAL_MS);
  expect(asked()).toEqual(["local", "local", "c1", "c1"]);
});

it("also drops an error of the machine before", async () => {
  let fail!: (e: Error) => void;
  run.mockReturnValueOnce(new Promise<ExecResult>((_, reject) => (fail = reject)) as ReturnType<typeof Shell.Run>);
  await start();
  useApp.setState({ conn: remote, target, root: "/repo" });
  await pass(0);
  fail(new Error("late"));
  await pass(0);
  expect(state()).toMatchObject({ machine: "c1", error: null });
});

it("asks nobody after the connection dropped, until it is back", async () => {
  useApp.setState({ conn: remote, target, root: "/repo" });
  await start();
  useApp.setState({ conn: null });
  expect(state()).toEqual({ machine: null, samples: [], error: null });
  expect(latest(state())).toBeUndefined();
  await pass(10 * INTERVAL_MS);
  expect(run).toHaveBeenCalledOnce();
  useApp.setState({ conn: { ...remote, id: "c2" } });
  await pass(0);
  expect(asked()).toEqual(["c1", "c2"]);
});

it("keeps the last 5 minutes", async () => {
  await start();
  const first = state().samples[0];
  await pass(RANGE_MS + 5 * INTERVAL_MS);
  const { samples } = state();
  expect(samples).not.toContain(first);
  expect(samples[samples.length - 1].time - samples[0].time).toBeLessThan(RANGE_MS);
  expect(samples).toHaveLength(RANGE_MS / INTERVAL_MS);
});

it("waits while the window is hidden", async () => {
  const hidden = vi.spyOn(document, "hidden", "get").mockReturnValue(true);
  await start();
  await pass(5 * INTERVAL_MS);
  document.dispatchEvent(new Event("visibilitychange"));
  expect(run).not.toHaveBeenCalled();
  hidden.mockReturnValue(false);
  document.dispatchEvent(new Event("visibilitychange"));
  await pass(0);
  expect(run).toHaveBeenCalledOnce();
  // Shown again while it is asking already.
  document.dispatchEvent(new Event("visibilitychange"));
  await pass(0);
  expect(run).toHaveBeenCalledOnce();
});

it("says why a reading failed, and tries again later", async () => {
  await start();
  run.mockRejectedValueOnce(new Error("sh took too long and was stopped"));
  await pass(INTERVAL_MS);
  expect(state()).toMatchObject({ error: "sh took too long and was stopped", samples: [{ cpu: 4 }] });
  expect(latest(state())).toBeUndefined();
  await pass(RETRY_MS - 1);
  expect(run).toHaveBeenCalledTimes(2);
  await pass(1);
  expect(state().error).toBeNull();
  expect(latest(state())).toMatchObject({ cpu: 4 });
});

it("gives up on a system it doesn't know", async () => {
  run.mockResolvedValue(says("system FreeBSD\n"));
  await start();
  expect(state().error).toContain("not on FreeBSD");
  await pass(10 * RETRY_MS);
  expect(run).toHaveBeenCalledOnce();
});

it("stops with the plugin", async () => {
  await start();
  stop();
  expect(state()).toEqual({ machine: null, samples: [], error: null });
  useApp.setState({ conn: remote, target, root: "/repo" });
  await pass(10 * INTERVAL_MS);
  expect(run).toHaveBeenCalledOnce();
});
