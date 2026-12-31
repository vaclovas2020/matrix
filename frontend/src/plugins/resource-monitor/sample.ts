// How the readings of a machine are written.
import type { ResourceSample } from "../../api";

type Memory = Pick<ResourceSample, "memUsed" | "memTotal">;

const GB = 1024 ** 3;
const MB = 1024 ** 2;

/** Memory of a machine with `total` bytes: in GB, or in MB when it has less than one. */
function amount(bytes: number, total: number): string {
  return total >= GB ? (bytes / GB).toFixed(1).replace(/\.0$/, "") : String(Math.round(bytes / MB));
}

const unit = (total: number) => (total >= GB ? "GB" : "MB");

/** e.g. "9.5 GB", in the unit for a machine with `total` bytes. */
export const formatMemory = (bytes: number, total: number) => `${amount(bytes, total)} ${unit(total)}`;

/** e.g. "9.5/24 GB". */
export const formatUsed = (m: Memory) => `${amount(m.memUsed, m.memTotal)}/${formatMemory(m.memTotal, m.memTotal)}`;

export const memPercent = (m: Memory) => (100 * m.memUsed) / m.memTotal;

export const formatPercent = (n: number) => `${Math.round(n)}%`;
