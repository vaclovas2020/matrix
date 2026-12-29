// Package semver compares versions like 1.2.3.
package semver

import (
	"regexp"
	"slices"
	"strconv"
)

var pattern = regexp.MustCompile(`^(\d+)\.(\d+)\.(\d+)(?:[-+][0-9A-Za-z.+-]*)?$`)

// Valid reports whether v is like 1.2.3, with any pre-release or build suffix.
func Valid(v string) bool { return pattern.MatchString(v) }

// parse splits a version into its numbers, leaving out its suffix.
func parse(v string) ([]int, bool) {
	m := pattern.FindStringSubmatch(v)
	if m == nil {
		return nil, false
	}
	n := make([]int, 3)
	for i := range n {
		n[i], _ = strconv.Atoi(m[i+1])
	}
	return n, true
}

// Compare is -1, 0 or 1 as a is older than, the same as or newer than b, leaving out their
// suffixes. A version that isn't Valid counts as older than any that is.
func Compare(a, b string) int {
	va, okA := parse(a)
	vb, okB := parse(b)
	switch {
	case okA && okB:
		return slices.Compare(va, vb)
	case okA:
		return 1
	case okB:
		return -1
	}
	return 0
}
