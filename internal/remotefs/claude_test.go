package remotefs

import (
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/vaclovas2020/matrix/internal/sshconn"
)

const testRoot = "/work/my.repo"

// sessionID makes the id of the nth test session.
func sessionID(n int) string {
	return fmt.Sprintf("%08x-0000-4000-8000-00000000abcd", n)
}

// jsonl encodes a session file's lines.
func jsonl(t *testing.T, lines ...any) string {
	t.Helper()
	var b strings.Builder
	for _, l := range lines {
		if s, ok := l.(string); ok {
			b.WriteString(s)
			b.WriteString("\n")
			continue
		}
		data, err := json.Marshal(l)
		if err != nil {
			t.Fatal(err)
		}
		b.Write(append(data, '\n'))
	}
	return b.String()
}

func userLine(cwd string, content any) map[string]any {
	return map[string]any{"type": "user", "cwd": cwd, "message": map[string]any{"role": "user", "content": content}}
}

// writeSession writes a session of root to the Claude projects folder under home.
func writeSession(t *testing.T, home, root, id, content string, mtime time.Time) {
	t.Helper()
	dir := filepath.Join(home, ".claude", "projects", claudeProjectDir(root))
	must(t, os.MkdirAll(dir, 0o755))
	p := filepath.Join(dir, id+".jsonl")
	must(t, os.WriteFile(p, []byte(content), 0o600))
	must(t, os.Chtimes(p, mtime, mtime))
}

func localSessions(t *testing.T, root string) []ClaudeSession {
	t.Helper()
	got, err := NewService(sshconn.NewRegistry()).ClaudeSessions(LocalID, root)
	if err != nil {
		t.Fatal(err)
	}
	return got
}

func TestClaudeProjectDir(t *testing.T) {
	if got := claudeProjectDir("/Users/me/projects/my.app_2"); got != "-Users-me-projects-my-app-2" {
		t.Fatalf("got %q", got)
	}
}

func TestClaudeSessionsTitles(t *testing.T) {
	home := t.TempDir()
	t.Setenv("HOME", home)
	now := time.Now()
	writeSession(t, home, testRoot, sessionID(0), jsonl(t,
		userLine(testRoot, "first prompt"),
		map[string]any{"type": "ai-title", "aiTitle": "AI title"},
		map[string]any{"type": "custom-title", "customTitle": "Renamed  by\nme"},
		map[string]any{"type": "ai-title", "aiTitle": "Later AI title"},
	), now.Add(-1*time.Minute))
	writeSession(t, home, testRoot, sessionID(1), jsonl(t,
		userLine(testRoot, "first prompt"),
		map[string]any{"type": "ai-title", "aiTitle": "Old AI title"},
		map[string]any{"type": "last-prompt", "lastPrompt": "last"},
		map[string]any{"type": "ai-title", "aiTitle": "New AI title"},
	), now.Add(-2*time.Minute))
	writeSession(t, home, testRoot, sessionID(2), jsonl(t,
		userLine(testRoot, "first prompt"),
		map[string]any{"type": "last-prompt", "lastPrompt": "the last prompt"},
	), now.Add(-3*time.Minute))
	writeSession(t, home, testRoot, sessionID(3), jsonl(t,
		map[string]any{"type": "user", "isMeta": true, "cwd": testRoot, "message": map[string]any{"content": "Caveat: meta"}},
		userLine(testRoot, "<command-name>/clear</command-name>"),
		userLine(testRoot, []any{map[string]any{"type": "tool_result", "content": "output"}}),
		userLine(testRoot, []any{map[string]any{"type": "image"}, map[string]any{"type": "text", "text": "  typed prompt  "}}),
		userLine(testRoot, "second prompt"),
		`{"type":"user",`, // a line still being written
	), now.Add(-4*time.Minute))
	long := strings.Repeat("é", maxTitleRunes+10)
	writeSession(t, home, testRoot, sessionID(4), jsonl(t, userLine(testRoot, long)), now.Add(-5*time.Minute))

	got := localSessions(t, testRoot)
	want := []string{"Renamed by me", "New AI title", "the last prompt", "typed prompt", strings.Repeat("é", maxTitleRunes-1) + "…"}
	if len(got) != len(want) {
		t.Fatalf("got %+v", got)
	}
	for i, s := range got {
		if s.ID != sessionID(i) || s.Title != want[i] {
			t.Errorf("%d: got %+v, want %s %q", i, s, sessionID(i), want[i])
		}
		if s.Mtime != now.Add(-time.Duration(i+1)*time.Minute).Unix() {
			t.Errorf("%d: mtime %d", i, s.Mtime)
		}
	}
}

func TestClaudeSessionsSkips(t *testing.T) {
	home := t.TempDir()
	t.Setenv("HOME", home)
	now := time.Now()
	dir := filepath.Join(home, ".claude", "projects", claudeProjectDir(testRoot))
	// Nothing typed yet.
	writeSession(t, home, testRoot, sessionID(0), jsonl(t, map[string]any{"type": "file-history-snapshot"}, "not json"), now)
	// Another folder with the same encoded name.
	writeSession(t, home, testRoot, sessionID(1), jsonl(t, userLine("/work/my/repo", "elsewhere")), now)
	// Not session files.
	must(t, os.WriteFile(filepath.Join(dir, "notes.jsonl"), []byte(jsonl(t, userLine(testRoot, "x"))), 0o600))
	must(t, os.WriteFile(filepath.Join(dir, sessionID(2)+".json"), []byte(jsonl(t, userLine(testRoot, "x"))), 0o600))
	must(t, os.Mkdir(filepath.Join(dir, sessionID(3)+".jsonl"), 0o755))
	// No working directory recorded: kept.
	writeSession(t, home, testRoot, sessionID(4), jsonl(t, map[string]any{"type": "ai-title", "aiTitle": "kept"}), now)

	got := localSessions(t, testRoot)
	if len(got) != 1 || got[0].ID != sessionID(4) || got[0].Title != "kept" {
		t.Fatalf("got %+v", got)
	}
}

func TestClaudeSessionsNone(t *testing.T) {
	t.Setenv("HOME", t.TempDir())
	if got := localSessions(t, testRoot); got == nil || len(got) != 0 {
		t.Fatalf("got %#v", got)
	}
}

func TestClaudeSessionsNewestFirstAndLimited(t *testing.T) {
	home := t.TempDir()
	t.Setenv("HOME", home)
	now := time.Now()
	for i := range maxClaudeSessions + 5 {
		writeSession(t, home, testRoot, sessionID(i), jsonl(t, userLine(testRoot, "p")), now.Add(-time.Duration(i)*time.Second))
	}
	got := localSessions(t, testRoot)
	if len(got) != maxClaudeSessions || got[0].ID != sessionID(0) || got[len(got)-1].ID != sessionID(maxClaudeSessions-1) {
		t.Fatalf("got %d sessions, first %s, last %s", len(got), got[0].ID, got[len(got)-1].ID)
	}
}

func TestClaudeSessionsLargeFile(t *testing.T) {
	home := t.TempDir()
	t.Setenv("HOME", home)
	filler := map[string]any{"type": "assistant", "message": map[string]any{"content": strings.Repeat("x", 1000)}}
	fill := func(n int) []any {
		out := make([]any, n)
		for i := range out {
			out[i] = filler
		}
		return out
	}
	now := time.Now()

	// The title is only in the end of the file; the working directory only in its start.
	lines := append([]any{userLine(testRoot, "first")}, fill(300)...)
	lines = append(lines, map[string]any{"type": "ai-title", "aiTitle": "from the end"})
	writeSession(t, home, testRoot, sessionID(0), jsonl(t, lines...), now)

	// Nothing to name it in the end: the first prompt does.
	lines = append([]any{userLine(testRoot, "the first prompt")}, fill(300)...)
	writeSession(t, home, testRoot, sessionID(1), jsonl(t, lines...), now.Add(-time.Second))

	// The start belongs to another folder.
	lines = append([]any{userLine("/work/my/repo", "elsewhere")}, fill(300)...)
	writeSession(t, home, testRoot, sessionID(2), jsonl(t, lines...), now.Add(-2*time.Second))

	got := localSessions(t, testRoot)
	if len(got) != 2 || got[0].Title != "from the end" || got[1].Title != "the first prompt" {
		t.Fatalf("got %+v", got)
	}
}

// fakeBackend serves a session folder from memory, and fails where told.
type fakeBackend struct {
	localBackend
	home    string
	homeErr error
	dirErr  error
	openErr error
	plain   bool // files can't be read at an offset
	readErr error
}

func (f fakeBackend) Getwd() (string, error) { return f.home, f.homeErr }

func (f fakeBackend) ReadDir(p string) ([]os.FileInfo, error) {
	if f.dirErr != nil {
		return nil, f.dirErr
	}
	return f.localBackend.ReadDir(p)
}

func (f fakeBackend) OpenFile(p string, flags int) (io.ReadWriteCloser, error) {
	if f.openErr != nil {
		return nil, f.openErr
	}
	file, err := f.localBackend.OpenFile(p, flags)
	if err != nil || !f.plain && f.readErr == nil {
		return file, err
	}
	if f.readErr != nil {
		return failingReaderAt{file, f.readErr}, nil
	}
	return struct{ io.ReadWriteCloser }{file}, nil
}

type failingReaderAt struct {
	io.ReadWriteCloser
	err error
}

func (r failingReaderAt) ReadAt([]byte, int64) (int, error) { return 0, r.err }

func TestClaudeSessionsErrors(t *testing.T) {
	home := t.TempDir()
	writeSession(t, home, testRoot, sessionID(0), jsonl(t, userLine(testRoot, "p")), time.Now())
	boom := errors.New("boom")

	if _, err := claudeSessions(fakeBackend{home: home, homeErr: boom}, testRoot, maxClaudeSessions); !errors.Is(err, boom) {
		t.Errorf("home: %v", err)
	}
	if _, err := claudeSessions(fakeBackend{home: home, dirErr: boom}, testRoot, maxClaudeSessions); !errors.Is(err, boom) {
		t.Errorf("list: %v", err)
	}
	// A session that can't be read is left out.
	for name, b := range map[string]fakeBackend{
		"open":   {home: home, openErr: boom},
		"plain":  {home: home, plain: true},
		"readAt": {home: home, readErr: boom},
	} {
		if got, err := claudeSessions(b, testRoot, maxClaudeSessions); err != nil || len(got) != 0 {
			t.Errorf("%s: %+v %v", name, got, err)
		}
	}
	if got, err := claudeSessions(fakeBackend{home: home}, testRoot, maxClaudeSessions); err != nil || len(got) != 1 {
		t.Errorf("readable: %+v %v", got, err)
	}
}

func TestClaudeSessionsUnknownConnection(t *testing.T) {
	if _, err := NewService(sshconn.NewRegistry()).ClaudeSessions("nope", testRoot); err == nil {
		t.Fatal("listed sessions of an unknown connection")
	}
}

// atHome is a backend whose home folder is set by the test.
type atHome struct {
	backend
	home string
}

func (b atHome) Getwd() (string, error) { return b.home, nil }

func TestClaudeSessionsOverSFTP(t *testing.T) {
	home := t.TempDir()
	writeSession(t, home, testRoot, sessionID(0), jsonl(t, userLine(testRoot, "remote prompt")), time.Now())
	got, err := claudeSessions(atHome{newTestClient(t), home}, testRoot, maxClaudeSessions)
	if err != nil || len(got) != 1 || got[0].Title != "remote prompt" {
		t.Fatalf("got %+v %v", got, err)
	}
}

func TestPromptText(t *testing.T) {
	for in, want := range map[string]string{
		`"hi"`: "hi",
		`[{"type":"text","text":"a"},{"type":"text","text":"b"}]`: "a",
		`[{"type":"tool_result"}]`:                                "",
		`{"weird":true}`:                                          "",
		`"<system-reminder>x"`:                                    "",
	} {
		if got := promptText(json.RawMessage(in)); got != want {
			t.Errorf("%s: got %q, want %q", in, got, want)
		}
	}
}

// sessionFiles writes what Claude Code keeps for session n of root under home, and returns
// their paths.
func sessionFiles(t *testing.T, home, root string, n int, cwd string) []string {
	t.Helper()
	id := sessionID(n)
	writeSession(t, home, root, id, jsonl(t, userLine(cwd, "prompt")), time.Now().Add(-time.Duration(n)*time.Second))
	dirs := []string{
		filepath.Join(home, ".claude", "projects", claudeProjectDir(root), id, "subagents"),
		filepath.Join(home, ".claude", "file-history", id),
		filepath.Join(home, ".claude", "session-env", id),
	}
	for _, d := range dirs {
		must(t, os.MkdirAll(d, 0o755))
		must(t, os.WriteFile(filepath.Join(d, "x"), []byte("x"), 0o600))
	}
	return append([]string{filepath.Join(home, ".claude", "projects", claudeProjectDir(root), id+".jsonl")}, dirs[0][:len(dirs[0])-len("/subagents")], dirs[1], dirs[2])
}

func exists(p string) bool {
	_, err := os.Lstat(p)
	return err == nil
}

func TestDeleteClaudeSession(t *testing.T) {
	home := t.TempDir()
	t.Setenv("HOME", home)
	s := NewService(sshconn.NewRegistry())
	gone := sessionFiles(t, home, testRoot, 0, testRoot)
	kept := sessionFiles(t, home, testRoot, 1, testRoot)

	must(t, s.DeleteClaudeSession(LocalID, testRoot, sessionID(0)))
	for _, p := range gone {
		if exists(p) {
			t.Errorf("%s is still there", p)
		}
	}
	for _, p := range kept {
		if !exists(p) {
			t.Errorf("%s was removed", p)
		}
	}
	// Already gone.
	must(t, s.DeleteClaudeSession(LocalID, testRoot, sessionID(0)))

	for _, bad := range []string{"", "../x", "notes", sessionID(1) + "/.."} {
		if err := s.DeleteClaudeSession(LocalID, testRoot, bad); err == nil {
			t.Errorf("deleted %q", bad)
		}
	}
	if err := s.DeleteClaudeSession("nope", testRoot, sessionID(1)); err == nil {
		t.Error("deleted on an unknown connection")
	}
}

func TestDeleteClaudeSessionErrors(t *testing.T) {
	boom := errors.New("boom")
	if err := deleteClaudeSession(fakeBackend{homeErr: boom}, testRoot, sessionID(0)); !errors.Is(err, boom) {
		t.Errorf("home: %v", err)
	}
	// A session file that can't be removed: a folder in its place.
	home := t.TempDir()
	must(t, os.MkdirAll(filepath.Join(home, ".claude", "projects", claudeProjectDir(testRoot), sessionID(0)+".jsonl", "x"), 0o755))
	if err := deleteClaudeSession(fakeBackend{home: home}, testRoot, sessionID(0)); err == nil {
		t.Error("removed a folder")
	}
}

func TestDeleteClaudeSessions(t *testing.T) {
	home := t.TempDir()
	t.Setenv("HOME", home)
	s := NewService(sshconn.NewRegistry())
	var all []string
	for i := range maxClaudeSessions + 2 {
		all = append(all, sessionFiles(t, home, testRoot, i, testRoot)...)
	}
	// Another folder's session in the same directory, and another folder's directory.
	other := sessionFiles(t, home, testRoot, 200, "/work/my/repo")
	elsewhere := sessionFiles(t, home, "/elsewhere", 201, "/elsewhere")

	n, err := s.DeleteClaudeSessions(LocalID, testRoot)
	if err != nil || n != maxClaudeSessions+2 {
		t.Fatalf("removed %d: %v", n, err)
	}
	for _, p := range all {
		if exists(p) {
			t.Errorf("%s is still there", p)
		}
	}
	for _, p := range append(other, elsewhere...) {
		if !exists(p) {
			t.Errorf("%s was removed", p)
		}
	}
	if n, err := s.DeleteClaudeSessions(LocalID, testRoot); n != 0 || err != nil {
		t.Errorf("again: %d %v", n, err)
	}
	if _, err := s.DeleteClaudeSessions("nope", testRoot); err == nil {
		t.Error("deleted on an unknown connection")
	}
}

// failingRemove can't remove files.
type failingRemove struct{ fakeBackend }

func (failingRemove) Remove(string) error { return errors.New("read-only") }

func TestDeleteClaudeSessionsErrors(t *testing.T) {
	boom := errors.New("boom")
	if _, err := deleteClaudeSessions(fakeBackend{dirErr: boom, home: t.TempDir()}, testRoot); !errors.Is(err, boom) {
		t.Errorf("list: %v", err)
	}
	home := t.TempDir()
	sessionFiles(t, home, testRoot, 0, testRoot)
	if n, err := deleteClaudeSessions(failingRemove{fakeBackend{home: home}}, testRoot); n != 0 || err == nil {
		t.Errorf("read-only: %d %v", n, err)
	}
}

func TestDeleteClaudeSessionOverSFTP(t *testing.T) {
	home := t.TempDir()
	files := sessionFiles(t, home, testRoot, 0, testRoot)
	c := atHome{newTestClient(t), home}
	must(t, deleteClaudeSession(c, testRoot, sessionID(0)))
	for _, p := range files {
		if exists(p) {
			t.Errorf("%s is still there", p)
		}
	}
	// Already gone, and a folder that was never there.
	must(t, deleteClaudeSession(c, testRoot, sessionID(0)))
	if got, err := claudeSessions(atHome{newTestClient(t), t.TempDir()}, testRoot, 0); err != nil || len(got) != 0 {
		t.Errorf("no folder: %+v %v", got, err)
	}
}
