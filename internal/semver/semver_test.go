package semver

import "testing"

func TestCompare(t *testing.T) {
	for _, c := range []struct {
		a, b string
		want int
	}{
		{"1.2.3", "1.2.3", 0},
		{"1.2.3", "1.10.0", -1},
		{"2.0.0", "1.99.99", 1},
		{"1.0.0-beta", "1.0.0", 0},
		{"dev", "1.0.0", -1},
		{"1.0.0", "dev", 1},
		{"dev", "x", 0},
		{"1.2.4", "1.2.3", 1},
	} {
		if got := Compare(c.a, c.b); got != c.want {
			t.Errorf("Compare(%q, %q) = %d, want %d", c.a, c.b, got, c.want)
		}
	}
}

func TestValid(t *testing.T) {
	for v, want := range map[string]bool{"1.2.3": true, "1.2.3-beta.1": true, "1.2.3+5": true, "1.2": false, "v1.2.3": false, "dev": false, "": false} {
		if Valid(v) != want {
			t.Errorf("Valid(%q) = %t", v, !want)
		}
	}
}
