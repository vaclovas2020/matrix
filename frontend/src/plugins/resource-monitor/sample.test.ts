import { expect, it } from "vitest";
import { formatMemory, formatPercent, formatUsed, memPercent } from "./sample";

const gb = 1024 ** 3;

it("shows memory in the unit of the machine's size", () => {
  expect(formatMemory(1.25 * gb, 8 * gb)).toBe("1.3 GB");
  expect(formatMemory(0.5 * gb, 8 * gb)).toBe("0.5 GB");
  expect(formatMemory(0.25 * gb, 0.5 * gb)).toBe("256 MB");
  expect(formatUsed({ memUsed: 9.13 * gb, memTotal: 24 * gb })).toBe("9.1/24 GB");
  expect(formatUsed({ memUsed: gb / 8, memTotal: gb / 2 })).toBe("128/512 MB");
});

it("shows whole percents", () => {
  expect(formatPercent(memPercent({ memUsed: 9.13 * gb, memTotal: 24 * gb }))).toBe("38%");
  expect(formatPercent(0.4)).toBe("0%");
});
