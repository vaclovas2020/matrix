// Readings of machines, as Go sends them to the Resource Monitor.
import type { ResourceSample, ResourceUsage } from "../api";

const GB = 1024 ** 3;

/** A reading of a Mac with 24 GB: 4% CPU, 9.1 GB in use. */
export const macSample = (over: Partial<ResourceSample> = {}): ResourceSample => ({
  time: 1000,
  cpu: 4,
  cores: 12,
  load: [1.35, 2.04, 4.31],
  memUsed: 9.13 * GB,
  memTotal: 24 * GB,
  ...over,
});

export const macUsage = (...samples: ResourceSample[]): ResourceUsage => ({ machine: "local", samples: samples.length ? samples : [macSample()], unsupported: "" });

/** A Linux host with 512 MB: 25% CPU, 128 MB in use. */
export const linuxUsage = (over: Partial<ResourceUsage> = {}): ResourceUsage => ({
  machine: "me@box me@box:22",
  samples: [{ time: 1000, cpu: 25, cores: 2, load: [0.52, 0.58, 0.59], memUsed: GB / 8, memTotal: GB / 2 }],
  unsupported: "",
  ...over,
});
