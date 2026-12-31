import { expect, it } from "vitest";
import { linux, mac } from "../../test/resources";
import { SCRIPT, UnsupportedSystem, formatMemory, formatPercent, formatUsed, memPercent, parseReading } from "./sample";

it("reads a Mac", () => {
  const r = parseReading(mac());
  expect(r).toEqual({ cpu: 4, cores: 12, load: [1.35, 2.04, 4.31], memTotal: 24 * 1024 ** 3, memUsed: (519710 - 32274 + 110830) * 16384 });
  expect(formatUsed(r)).toBe("9.1/24 GB");
  expect(formatPercent(memPercent(r))).toBe("38%");
});

it("reads iostat's columns also where they touch", () => {
  expect(parseReading(mac("  0  0100  0.01 0.02 0.03")).cpu).toBe(0);
  expect(parseReading(mac("100  0  0 12.00 9.00 8.00")).cpu).toBe(100);
  expect(parseReading(mac(" 60 40  0 12.00 9.00 8.00")).cpu).toBe(100);
});

it("reads a Linux host", () => {
  const r = parseReading(linux);
  expect(r).toMatchObject({ cores: 2, load: [0.52, 0.58, 0.59], memTotal: 512 * 1024 ** 2, memUsed: 128 * 1024 ** 2 });
  // Of 200 ticks, 140 were idle and 10 waited for a disk.
  expect(r.cpu).toBeCloseTo(25);
  expect(formatUsed(r)).toBe("128/512 MB");
});

it("reads Linux kernels that don't say how much memory is available", () => {
  const r = parseReading(linux.replace(/MemAvailable.*\n/, ""));
  expect(r.memUsed).toBe((524288 - 300000) * 1024);
});

it("counts no CPU when no time went by, and keeps within the limits", () => {
  const still = linux.replace("cpu  1020 0 530 8140 510", "cpu  1000 0 500 8000 500");
  expect(parseReading(still).cpu).toBe(0);
  // A counter that went back, as iowait can.
  expect(parseReading(linux.replace("cpu  1020 0 530 8140 510", "cpu  1000 0 500 8100 490")).cpu).toBe(0);
});

it("says when something is missing", () => {
  const unread = "The machine's CPU and memory can't be read.";
  expect(() => parseReading(mac(""))).toThrow(unread);
  expect(() => parseReading(linux.replace(/MemTotal.*\n/, ""))).toThrow(unread);
  expect(() => parseReading(linux.replace(/load.*\n/, ""))).toThrow(unread);
  expect(() => parseReading("system Linux\ncpu  1 2 3 4 5 6 7 8\n")).toThrow(unread);
});

it("only knows Linux and macOS", () => {
  expect(() => parseReading("system FreeBSD\n")).toThrow(UnsupportedSystem);
  expect(() => parseReading("system FreeBSD\n")).toThrow("not on FreeBSD");
  expect(() => parseReading("")).toThrow("not on this system");
});

it("shows memory in the unit of the machine's size", () => {
  const gb = 1024 ** 3;
  expect(formatMemory(1.25 * gb, 8 * gb)).toBe("1.3 GB");
  expect(formatMemory(0.5 * gb, 8 * gb)).toBe("0.5 GB");
  expect(formatMemory(0.25 * gb, 0.5 * gb)).toBe("256 MB");
});

it("asks with a script that any login shell passes on as it is", () => {
  expect(SCRIPT).not.toMatch(/['\\]/);
});
