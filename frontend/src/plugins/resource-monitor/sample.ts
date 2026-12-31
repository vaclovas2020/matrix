// How busy a machine is: the script that asks it, for Linux and macOS, and what its answer says.

/** How much of a machine is in use, at one moment. */
export interface Reading {
  /** Percent of all the cores together. */
  cpu: number;
  cores: number;
  /** Load averages of the last 1, 5 and 15 minutes. */
  load: number[];
  /** Bytes. */
  memUsed: number;
  memTotal: number;
}

/** The machine runs a system the script can't ask. */
export class UnsupportedSystem extends Error {
  constructor(system: string) {
    super(`The Resource Monitor works on Linux and macOS, not on ${system || "this system"}.`);
  }
}

/**
 * Prints a line with the system, then what the parsers below read. Both systems take a second,
 * over which the CPU is measured. It goes through any login shell in single quotes, so it has
 * no quotes of that kind nor backslashes.
 */
export const SCRIPT = `PATH="$PATH:/usr/bin:/bin:/usr/sbin:/sbin"; LC_ALL=C; export PATH LC_ALL
system=$(uname -s)
echo "system $system"
case $system in
Linux)
  head -n 1 /proc/stat
  sleep 1
  head -n 1 /proc/stat
  echo "cores $(grep -c ^processor /proc/cpuinfo)"
  echo "load $(cat /proc/loadavg)"
  cat /proc/meminfo
  ;;
Darwin)
  echo "cores $(sysctl -n hw.logicalcpu)"
  echo "load $(sysctl -n vm.loadavg | tr -d "{}")"
  echo "memsize $(sysctl -n hw.memsize)"
  echo "pagesize $(sysctl -n hw.pagesize)"
  vm_stat
  echo "iostat $(iostat -n 0 -c 2 -w 1 | tail -n 1)"
  ;;
esac`;

/** Reads what SCRIPT printed. Throws UnsupportedSystem, or an error when something is missing. */
export function parseReading(out: string): Reading {
  const lines = out.split("\n");
  /** What follows `name` at the start of a line. */
  const after = (name: string) => lines.find((l) => l.startsWith(name))?.slice(name.length);
  /** The number after `name`, which may have a unit or a full stop behind it. */
  const num = (name: string) => parseFloat(after(name) ?? "");

  const system = (after("system ") ?? "").trim();
  if (system !== "Linux" && system !== "Darwin") throw new UnsupportedSystem(system);
  const usage = system === "Linux" ? { cpu: linuxCpu(lines), ...linuxMemory(num) } : { cpu: macCpu(after("iostat ") ?? ""), ...macMemory(num) };
  const load = (after("load ") ?? "").trim().split(/\s+/).slice(0, 3).map(Number);
  const reading = { ...usage, cores: num("cores "), load };
  const { cpu, memUsed, memTotal, cores } = reading;
  if (![cpu, memUsed, memTotal, cores, ...load].every(Number.isFinite) || load.length < 3 || memTotal <= 0)
    throw new Error("The machine's CPU and memory can't be read.");
  return { ...reading, cpu: clamp(cpu, 100), memUsed: clamp(memUsed, memTotal) };
}

const clamp = (n: number, max: number) => Math.min(Math.max(n, 0), max);

/** The share of time the cores weren't idle between the two "cpu" lines of /proc/stat. */
function linuxCpu(lines: string[]): number {
  // user, nice, system, idle, iowait, irq, softirq, steal. The guest times after them are in user already.
  const [a, b] = lines.filter((l) => l.startsWith("cpu ")).map((l) => l.trim().split(/\s+/).slice(1, 9).map(Number));
  if (!a || !b) return NaN;
  const spent = b.map((n, i) => n - a[i]);
  const total = spent.reduce((sum, n) => sum + n, 0);
  return total > 0 ? 100 * (1 - (spent[3] + (spent[4] ?? 0)) / total) : 0;
}

function linuxMemory(num: (name: string) => number) {
  const total = num("MemTotal:");
  let available = num("MemAvailable:");
  // Kernels before 3.14 don't say; this is what they had for it.
  if (Number.isNaN(available)) available = num("MemFree:") + num("Buffers:") + num("Cached:");
  return { memTotal: total * 1024, memUsed: (total - available) * 1024 };
}

/**
 * iostat's columns are user, system and idle time in whole percents, 3 characters each and with
 * nothing between them: idle at 100 touches the one before it.
 */
const macCpu = (line: string) => 100 - parseInt(line.slice(6, 9), 10);

/** What Activity Monitor calls Memory Used: that of apps, wired, and compressed. */
function macMemory(num: (name: string) => number) {
  const pages = num("Anonymous pages:") - num("Pages purgeable:") + num("Pages wired down:") + num("Pages occupied by compressor:");
  return { memTotal: num("memsize "), memUsed: pages * num("pagesize ") };
}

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
export const formatUsed = (r: Reading) => `${amount(r.memUsed, r.memTotal)}/${formatMemory(r.memTotal, r.memTotal)}`;

export const memPercent = (r: Reading) => (100 * r.memUsed) / r.memTotal;

export const formatPercent = (n: number) => `${Math.round(n)}%`;
