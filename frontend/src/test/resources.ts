// What the Resource Monitor's script (sample.ts) prints on each system.

/** A Mac with 24 GB: 4% CPU, 9.1 GB in use. `iostat` replaces the last line's columns. */
export const mac = (iostat = "  2  2 96  1.35 2.04 4.31") => `system Darwin
cores 12
load  1.35 2.04 4.31 
memsize 25769803776
pagesize 16384
Mach Virtual Memory Statistics: (page size of 16384 bytes)
Pages free:                                   213067.
Pages active:                                 604361.
Pages wired down:                             110830.
Pages purgeable:                               32274.
"Translation faults":                        5609334.
File-backed pages:                            688069.
Anonymous pages:                              519710.
Pages stored in compressor:                     9000.
Pages occupied by compressor:                      0.
iostat ${iostat}
`;

/** A Linux host with 512 MB: 25% CPU, 128 MB in use. */
export const linux = `system Linux
cpu  1000 0 500 8000 500 0 0 0 0 0
cpu  1020 0 530 8140 510 0 0 0 0 0
cores 2
load 0.52 0.58 0.59 1/389 12345
MemTotal:         524288 kB
MemFree:          100000 kB
MemAvailable:     393216 kB
Buffers:           20000 kB
Cached:           180000 kB
SwapCached:            0 kB
`;
