package resources

import (
	"errors"
	"math"
	"strings"
	"testing"
)

// What the script prints on a Mac with 24 GB, but for iostat's line.
const macOutput = `system Darwin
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
Pages occupied by compressor:                      5.
`

// What it prints on a Linux host with 512 MB, of which 128 are in use.
const linuxOutput = `system Linux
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
`

func mac(iostat string) string { return macOutput + "iostat " + iostat + "\n" }

func TestParseMac(t *testing.T) {
	r, err := parse(mac("  2  2 96  1.35 2.04 4.31"))
	want := Reading{CPU: 4, Cores: 12, Load: [3]float64{1.35, 2.04, 4.31}, MemTotal: 24 << 30, MemUsed: (519710 - 32274 + 110830 + 5) * 16384}
	if err != nil || r != want {
		t.Errorf("got %+v, %v; want %+v", r, err, want)
	}
}

// iostat's columns touch when one is at 100.
func TestParseMacCPU(t *testing.T) {
	for line, want := range map[string]float64{
		"  0  0100  0.01 0.02 0.03": 0,
		"100  0  0 12.00 9.00 8.00": 100,
		" 60 40  0 12.00 9.00 8.00": 100,
	} {
		if r, err := parse(mac(line)); err != nil || r.CPU != want {
			t.Errorf("%q: got %v, %v; want %v", line, r.CPU, err, want)
		}
	}
}

func TestParseLinux(t *testing.T) {
	r, err := parse(linuxOutput)
	if err != nil {
		t.Fatal(err)
	}
	// Of 200 ticks, 140 were idle and 10 waited for a disk.
	if math.Abs(r.CPU-25) > 1e-9 {
		t.Errorf("CPU: got %v", r.CPU)
	}
	r.CPU = 0
	if want := (Reading{Cores: 2, Load: [3]float64{0.52, 0.58, 0.59}, MemTotal: 512 << 20, MemUsed: 128 << 20}); r != want {
		t.Errorf("got %+v, want %+v", r, want)
	}
}

func TestParseLinuxVariants(t *testing.T) {
	const second = "cpu  1020 0 530 8140 510"
	// Kernels that don't say how much memory is available.
	if r, err := parse(strings.Replace(linuxOutput, "MemAvailable:", "Other:", 1)); err != nil || r.MemUsed != (524288-300000)*1024 {
		t.Errorf("without MemAvailable: got %v, %v", r.MemUsed, err)
	}
	// No time went by.
	if r, err := parse(strings.Replace(linuxOutput, second, "cpu  1000 0 500 8000 500", 1)); err != nil || r.CPU != 0 {
		t.Errorf("no time: got %v, %v", r.CPU, err)
	}
	// A counter that went back, as iowait's can.
	if r, err := parse(strings.Replace(linuxOutput, second, "cpu  990 0 500 8100 500", 1)); err != nil || r.CPU != 0 {
		t.Errorf("counter back: got %v, %v", r.CPU, err)
	}
}

func TestParseIncomplete(t *testing.T) {
	for name, out := range map[string]string{
		"no iostat":   macOutput,
		"cut iostat":  mac("  2  2"),
		"bad iostat":  mac("us sy id  1.35 2.04 4.31"),
		"no memory":   strings.Replace(linuxOutput, "MemTotal:", "Other:", 1),
		"zero memory": strings.Replace(linuxOutput, "524288 kB", "0 kB", 1),
		"no load":     strings.Replace(linuxOutput, "load", "other", 1),
		"one cpu":     strings.Replace(linuxOutput, "cpu  1020", "other  1020", 1),
	} {
		if _, err := parse(out); !errors.Is(err, errUnread) {
			t.Errorf("%s: got %v", name, err)
		}
	}
}

func TestParseUnsupported(t *testing.T) {
	for out, want := range map[string]string{
		"system FreeBSD\n": "not on FreeBSD.",
		"":                 "not on this system.",
	} {
		var unsupported unsupportedError
		if _, err := parse(out); !errors.As(err, &unsupported) || !strings.HasSuffix(err.Error(), want) {
			t.Errorf("%q: got %v", out, err)
		}
	}
}
