package remotefs

import (
	"os"
	"path/filepath"
	"testing"

	"github.com/vaclovas2020/matrix/internal/sshconn"
)

func TestWriteExecutable(t *testing.T) {
	reg := sshconn.NewRegistry()
	p := filepath.Join(t.TempDir(), "a/b/tool")
	for _, text := range []string{"one", "two"} {
		must(t, WriteExecutable(reg, LocalID, p, []byte(text)))
		b, err := os.ReadFile(p)
		must(t, err)
		if st, _ := os.Stat(p); string(b) != text || st.Mode() != 0o755 {
			t.Fatalf("got %q, %v", b, st.Mode())
		}
		// A replaced one is executable whatever its mode was.
		must(t, os.Chmod(p, 0o600))
	}
	if err := WriteExecutable(reg, LocalID, filepath.Join(p, "in-a-file"), nil); err == nil {
		t.Fatal("wrote below a file")
	}
	if err := WriteExecutable(reg, "gone", p, nil); err == nil {
		t.Fatal("wrote on a machine that isn't connected")
	}
}

func TestReadHomeFile(t *testing.T) {
	reg := sshconn.NewRegistry()
	home := t.TempDir()
	t.Setenv("HOME", home)
	must(t, os.WriteFile(filepath.Join(home, "log"), []byte("12345"), 0o644))
	read := func(rel string, want bool) (string, int64) {
		t.Helper()
		var size int64
		b, err := ReadHomeFile(reg, LocalID, rel, 3, func(n int64) bool { size = n; return want })
		must(t, err)
		return string(b), size
	}
	if got, size := read("log", true); got != "123" || size != 5 {
		t.Fatalf("got %q of %d", got, size)
	}
	if got, size := read("log", false); got != "" || size != 5 {
		t.Fatalf("read %q of %d unasked", got, size)
	}
	if got, size := read("none", true); got != "" || size != -1 {
		t.Fatalf("got %q of %d", got, size)
	}
	if _, err := ReadHomeFile(reg, "gone", "log", 3, func(int64) bool { return true }); err == nil {
		t.Fatal("read on a machine that isn't connected")
	}
}
