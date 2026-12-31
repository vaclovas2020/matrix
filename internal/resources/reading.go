package resources

import (
	"errors"
	"math"
	"strconv"
	"strings"
)

// Reading is how much of a machine is in use, at one moment.
type Reading struct {
	// CPU is the percentage of all the cores together.
	CPU   float64 `json:"cpu"`
	Cores int     `json:"cores"`
	// Load has the load averages of the last 1, 5 and 15 minutes.
	Load [3]float64 `json:"load"`
	// MemUsed and MemTotal are in bytes.
	MemUsed  float64 `json:"memUsed"`
	MemTotal float64 `json:"memTotal"`
}

// script prints a line with the system, then what parse reads. Both systems take a second,
// over which the CPU is measured.
const script = `PATH="$PATH:/usr/bin:/bin:/usr/sbin:/sbin"; LC_ALL=C; export PATH LC_ALL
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
esac`

// unsupportedError says that the machine runs a system the script can't read.
type unsupportedError struct{ system string }

func (e unsupportedError) Error() string {
	name := e.system
	if name == "" {
		name = "this system"
	}
	return "The Resource Monitor works on Linux and macOS, not on " + name + "."
}

// errUnread says that something is missing in what the script printed.
var errUnread = errors.New("the machine's CPU and memory can't be read")

// output is what the script printed, by line.
type output []string

// after is what follows name at the start of a line, or "" when no line has it.
func (o output) after(name string) string {
	for _, l := range o {
		if rest, ok := strings.CutPrefix(l, name); ok {
			return rest
		}
	}
	return ""
}

// num is the number after name, which may have a unit or a full stop behind it; NaN without one.
func (o output) num(name string) float64 {
	return number(strings.Fields(o.after(name)), 0)
}

func number(fields []string, i int) float64 {
	if i >= len(fields) {
		return math.NaN()
	}
	n, err := strconv.ParseFloat(strings.TrimSuffix(fields[i], "."), 64)
	if err != nil {
		return math.NaN()
	}
	return n
}

// parse reads what the script printed. The error is an unsupportedError on other systems.
func parse(out string) (Reading, error) {
	o := output(strings.Split(out, "\n"))
	var r Reading
	switch system := strings.TrimSpace(o.after("system ")); system {
	case "Linux":
		r.CPU = linuxCPU(o)
		r.MemTotal, r.MemUsed = linuxMemory(o)
	case "Darwin":
		r.CPU = macCPU(o.after("iostat "))
		r.MemTotal, r.MemUsed = macMemory(o)
	default:
		return Reading{}, unsupportedError{system}
	}
	cores := o.num("cores ")
	load := strings.Fields(o.after("load "))
	for i := range r.Load {
		r.Load[i] = number(load, i)
	}
	for _, n := range []float64{r.CPU, r.MemUsed, r.MemTotal, cores, r.Load[0], r.Load[1], r.Load[2]} {
		if math.IsNaN(n) || math.IsInf(n, 0) {
			return Reading{}, errUnread
		}
	}
	if r.MemTotal <= 0 {
		return Reading{}, errUnread
	}
	r.Cores = int(cores)
	r.CPU = min(max(r.CPU, 0), 100)
	r.MemUsed = min(max(r.MemUsed, 0), r.MemTotal)
	return r, nil
}

// linuxCPU is the share of time the cores weren't idle between the two "cpu" lines of
// /proc/stat, in percent.
func linuxCPU(o output) float64 {
	var lines [][]string
	for _, l := range o {
		if strings.HasPrefix(l, "cpu ") {
			lines = append(lines, strings.Fields(l)[1:])
		}
	}
	if len(lines) != 2 {
		return math.NaN()
	}
	// user, nice, system, idle, iowait, irq, softirq, steal. The guest times after them are
	// in user already.
	var total, idle float64
	for i := range 8 {
		spent := number(lines[1], i) - number(lines[0], i)
		total += spent
		if i == 3 || i == 4 {
			idle += spent
		}
	}
	if total <= 0 {
		return 0
	}
	return 100 * (1 - idle/total)
}

func linuxMemory(o output) (total, used float64) {
	total = o.num("MemTotal:")
	available := o.num("MemAvailable:")
	if math.IsNaN(available) {
		// Kernels before 3.14 don't say; this is what they had for it.
		available = o.num("MemFree:") + o.num("Buffers:") + o.num("Cached:")
	}
	return total * 1024, (total - available) * 1024
}

// macCPU reads the last line of iostat. Its columns are user, system and idle time in whole
// percents, 3 characters each and with nothing between them: idle at 100 touches the one
// before it.
func macCPU(line string) float64 {
	if len(line) < 9 {
		return math.NaN()
	}
	return 100 - number(strings.Fields(line[6:9]), 0)
}

// macMemory counts as used what Activity Monitor calls Memory Used: the memory of apps,
// wired, and compressed.
func macMemory(o output) (total, used float64) {
	pages := o.num("Anonymous pages:") - o.num("Pages purgeable:") + o.num("Pages wired down:") + o.num("Pages occupied by compressor:")
	return o.num("memsize "), pages * o.num("pagesize ")
}
