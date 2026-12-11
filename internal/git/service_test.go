package git

import (
	"os"
	"os/exec"
	"path/filepath"
	"reflect"
	"slices"
	"strings"
	"testing"

	"github.com/vaclovas2020/matrix/internal/remotefs"
	"github.com/vaclovas2020/matrix/internal/sshconn"
	"github.com/vaclovas2020/matrix/internal/testsshd"
	"golang.org/x/crypto/ssh/knownhosts"
)

// eachHost runs a test against this Mac and against an SSH host, with an isolated git
// configuration. dir is an empty folder with a space and a quote in its name.
func eachHost(t *testing.T, test func(t *testing.T, s *Service, connID, dir string)) {
	for _, kind := range []string{"local", "remote"} {
		t.Run(kind, func(t *testing.T) {
			home, err := filepath.EvalSymlinks(t.TempDir())
			must(t, err)
			t.Setenv("HOME", home)
			t.Setenv("SSH_AUTH_SOCK", "")
			writeFile(t, filepath.Join(home, ".gitconfig"),
				"[user]\n\tname = Test\n\temail = test@example.com\n[init]\n\tdefaultBranch = main\n")
			dir := filepath.Join(home, "it's here")
			must(t, os.Mkdir(dir, 0o755))

			reg := sshconn.NewRegistry()
			connID := remotefs.LocalID
			if kind == "remote" {
				connID = connect(t, reg, home)
			}
			test(t, NewService(reg), connID, dir)
		})
	}
}

func connect(t *testing.T, reg *sshconn.Registry, home string) string {
	t.Helper()
	srv := testsshd.Start(t, "alice", "pw")
	line := knownhosts.Line([]string{knownhosts.Normalize(srv.Addr)}, srv.HostKey)
	must(t, os.Mkdir(filepath.Join(home, ".ssh"), 0o700))
	writeFile(t, filepath.Join(home, ".ssh", "known_hosts"), line+"\n")
	svc := sshconn.NewService(reg)
	t.Cleanup(func() { _ = svc.ServiceShutdown() })
	res := svc.Connect(sshconn.ConnectRequest{Host: "127.0.0.1", Port: srv.Port, User: "alice", Password: "pw"})
	if res.Connection == nil {
		t.Fatalf("connect: %+v", res)
	}
	return res.Connection.ID
}

func TestStageAndCommit(t *testing.T) {
	eachHost(t, func(t *testing.T, s *Service, id, dir string) {
		if st, err := s.Status(id, dir); err != nil || st.Repo {
			t.Fatalf("outside a repository: %+v %v", st, err)
		}
		git(t, dir, "init", "-q")
		must(t, os.Mkdir(filepath.Join(dir, "sub"), 0o755))
		writeFile(t, filepath.Join(dir, "a b.txt"), "a\n")
		writeFile(t, filepath.Join(dir, "sub", "*.txt"), "star\n")
		writeFile(t, filepath.Join(dir, "sub", "ž.txt"), "z\n")

		// The whole repository is reported, also from a folder inside it.
		st := status(t, s, id, filepath.Join(dir, "sub"))
		if st.Root != dir || st.Branch != "main" || st.Commit != "" || len(st.Files) != 3 {
			t.Fatalf("new repository: %+v", st)
		}

		// Unstaging works before the first commit, and names are not patterns.
		must(t, s.Stage(id, dir, []string{"a b.txt", "sub/*.txt"}))
		must(t, s.Unstage(id, dir, []string{"a b.txt"}))
		want := []FileStatus{
			{Path: "sub/*.txt", Index: "A"},
			{Path: "a b.txt", Worktree: "?"},
			{Path: "sub/ž.txt", Worktree: "?"},
		}
		if st := status(t, s, id, dir); !reflect.DeepEqual(st.Files, want) {
			t.Fatalf("got %+v, want %+v", st.Files, want)
		}

		if err := s.Commit(id, dir, " ", false); err == nil {
			t.Fatal("committed without a message")
		}
		must(t, s.Commit(id, dir, "It's \"quoted\"\n\n# not a comment", false))
		if got := git(t, dir, "log", "-1", "--format=%B"); got != "It's \"quoted\"\n\n# not a comment" {
			t.Fatalf("message = %q", got)
		}
		must(t, s.Commit(id, dir, "rest", true))
		if st := status(t, s, id, dir); len(st.Files) != 0 || len(st.Commit) != 7 {
			t.Fatalf("after committing everything: %+v", st)
		}
		if err := s.Commit(id, dir, "empty", false); err == nil || !strings.Contains(err.Error(), "nothing to commit") {
			t.Fatalf("empty commit: %v", err)
		}

		must(t, os.Rename(filepath.Join(dir, "a b.txt"), filepath.Join(dir, "c d.txt")))
		must(t, os.Remove(filepath.Join(dir, "sub", "ž.txt")))
		must(t, s.Stage(id, dir, nil))
		want = []FileStatus{
			{Path: "c d.txt", OrigPath: "a b.txt", Index: "R"},
			{Path: "sub/ž.txt", Index: "D"},
		}
		if st := status(t, s, id, dir); !reflect.DeepEqual(st.Files, want) {
			t.Fatalf("got %+v, want %+v", st.Files, want)
		}
		must(t, s.Unstage(id, dir, nil))
		for _, f := range status(t, s, id, dir).Files {
			if f.Index != "" {
				t.Fatalf("still staged: %+v", f)
			}
		}
	})
}

func TestIgnoredFiles(t *testing.T) {
	eachHost(t, func(t *testing.T, s *Service, id, dir string) {
		git(t, dir, "init", "-q")
		must(t, os.MkdirAll(filepath.Join(dir, "build", "deep"), 0o755))
		must(t, os.Mkdir(filepath.Join(dir, "sub"), 0o755))
		writeFile(t, filepath.Join(dir, ".gitignore"), "build\n*.log\n")
		writeFile(t, filepath.Join(dir, "build", "deep", "out"), "")
		writeFile(t, filepath.Join(dir, "sub", "a ž.log"), "")
		writeFile(t, filepath.Join(dir, "sub", "tracked.log"), "")
		git(t, dir, "add", "-f", "sub/tracked.log")

		// The same from a folder that is ignored itself.
		for _, from := range []string{dir, filepath.Join(dir, "build", "deep")} {
			st := status(t, s, id, from)
			if want := []string{"build", "sub/a ž.log"}; !reflect.DeepEqual(st.Ignored, want) {
				t.Fatalf("from %s: got %q, want %q", from, st.Ignored, want)
			}
			if len(st.Files) != 2 { // .gitignore and tracked.log
				t.Fatalf("files: %+v", st.Files)
			}
		}
	})
}

func TestFailedHookShowsItsOutput(t *testing.T) {
	eachHost(t, func(t *testing.T, s *Service, id, dir string) {
		git(t, dir, "init", "-q")
		hook := filepath.Join(dir, ".git", "hooks", "pre-commit")
		must(t, os.MkdirAll(filepath.Dir(hook), 0o755))
		must(t, os.WriteFile(hook, []byte("#!/bin/sh\necho lint failed\nexit 1\n"), 0o755))
		writeFile(t, filepath.Join(dir, "f"), "")
		if err := s.Commit(id, dir, "m", true); err == nil || !strings.Contains(err.Error(), "lint failed") {
			t.Fatalf("err = %v", err)
		}
	})
}

func TestBranches(t *testing.T) {
	eachHost(t, func(t *testing.T, s *Service, id, dir string) {
		_, other := clones(t, dir)
		git(t, other, "checkout", "-q", "-b", "feature/one")
		writeFile(t, filepath.Join(other, "one"), "1")
		git(t, other, "add", "-A")
		git(t, other, "commit", "-q", "-m", "one")
		git(t, other, "push", "-q", "-u", "origin", "feature/one")
		work := filepath.Join(dir, "work")
		git(t, work, "fetch", "-q")

		branches := func() []Branch {
			t.Helper()
			b, err := s.Branches(id, work)
			must(t, err)
			return b
		}
		if got, want := branches(), []Branch{{"main", false}, {"origin/feature/one", true}}; !slices.Equal(got, want) {
			t.Fatalf("got %v, want %v", got, want)
		}
		must(t, s.Switch(id, work, Branch{"origin/feature/one", true}))
		if st := status(t, s, id, work); st.Branch != "feature/one" || st.Upstream != "origin/feature/one" {
			t.Fatalf("after switching to a remote branch: %+v", st)
		}
		must(t, s.CreateBranch(id, work, "two"))
		must(t, s.Switch(id, work, Branch{Name: "main"}))
		if got := branches(); len(got) != 3 || slices.ContainsFunc(got, func(b Branch) bool { return b.Remote }) {
			t.Fatalf("branches = %v", got)
		}

		// Switching must not overwrite local changes.
		writeFile(t, filepath.Join(work, "one"), "mine")
		if err := s.Switch(id, work, Branch{Name: "two"}); err == nil {
			t.Fatal("switched over a conflicting file")
		}
		for _, name := range []string{"-f", "a b"} {
			if err := s.CreateBranch(id, work, name); err == nil {
				t.Fatalf("created branch %q", name)
			}
		}
	})
}

func TestFetchAndPullForgetDeletedBranches(t *testing.T) {
	eachHost(t, func(t *testing.T, s *Service, id, dir string) {
		work, other := clones(t, dir)
		expect := func(want ...Branch) {
			t.Helper()
			got, err := s.Branches(id, work)
			must(t, err)
			if !slices.Equal(got, want) {
				t.Fatalf("got %v, want %v", got, want)
			}
		}
		main, topic := Branch{"main", false}, Branch{"origin/topic", true}

		git(t, other, "push", "-q", "origin", "HEAD:topic")
		commitFile(t, other, "theirs", "1")
		git(t, other, "push", "-q")
		must(t, s.Fetch(id, work))
		expect(main, topic)
		// Fetching only tells that there is something to pull.
		if st := status(t, s, id, work); st.Behind != 1 {
			t.Fatalf("after fetching: %+v", st)
		}
		if _, err := os.Stat(filepath.Join(work, "theirs")); err == nil {
			t.Fatal("fetching changed the files")
		}

		git(t, other, "push", "-q", "origin", ":topic")
		expect(main, topic)
		must(t, s.Fetch(id, work))
		expect(main)

		git(t, other, "push", "-q", "origin", "HEAD:topic")
		must(t, s.Fetch(id, work))
		// A local branch stays when the one it came from is deleted.
		git(t, work, "branch", "-q", "kept", "origin/topic")
		git(t, other, "push", "-q", "origin", ":topic")
		must(t, s.Pull(id, work))
		got, err := s.Branches(id, work)
		must(t, err)
		if len(got) != 2 || slices.Contains(got, topic) {
			t.Fatalf("after pulling: %v", got)
		}

		git(t, work, "remote", "set-url", "origin", filepath.Join(dir, "missing.git"))
		if err := s.Fetch(id, work); err == nil {
			t.Fatal("fetched from a remote that doesn't exist")
		}
	})
}

func TestPullAndPush(t *testing.T) {
	eachHost(t, func(t *testing.T, s *Service, id, dir string) {
		work, other := clones(t, dir)
		commitFile(t, other, "theirs", "1")
		git(t, other, "push", "-q")

		must(t, s.Pull(id, work))
		if _, err := os.Stat(filepath.Join(work, "theirs")); err != nil {
			t.Fatal(err)
		}

		// A diverged branch can't be pushed, and is merged when pulled.
		commitFile(t, other, "theirs", "2")
		git(t, other, "push", "-q")
		commitFile(t, work, "ours", "1")
		if err := s.Push(id, work); err == nil || !strings.Contains(err.Error(), "rejected") {
			t.Fatalf("push: %v", err)
		}
		git(t, work, "fetch", "-q")
		if st := status(t, s, id, work); st.Ahead != 1 || st.Behind != 1 {
			t.Fatalf("diverged: %+v", st)
		}
		must(t, s.Pull(id, work))
		must(t, s.Push(id, work))
		if st := status(t, s, id, work); st.Ahead != 0 || st.Behind != 0 {
			t.Fatalf("after pushing: %+v", st)
		}

		// A new branch is created on the remote.
		must(t, s.CreateBranch(id, work, "topic"))
		if st := status(t, s, id, work); st.Upstream != "" || !st.HasRemote {
			t.Fatalf("new branch: %+v", st)
		}
		must(t, s.Push(id, work))
		if st := status(t, s, id, work); st.Upstream != "origin/topic" || !st.HasRemote {
			t.Fatalf("published branch: %+v", st)
		}

		git(t, work, "remote", "remove", "origin")
		if st := status(t, s, id, work); st.HasRemote {
			t.Fatalf("without a remote: %+v", st)
		}
		if err := s.Push(id, work); err == nil || !strings.Contains(err.Error(), "no remote") {
			t.Fatalf("push without a remote: %v", err)
		}
	})
}

func TestConflicts(t *testing.T) {
	eachHost(t, func(t *testing.T, s *Service, id, dir string) {
		work, other := clones(t, dir)
		commitFile(t, other, "f", "theirs")
		git(t, other, "push", "-q")
		commitFile(t, work, "f", "ours")

		if err := s.Pull(id, work); err == nil || !strings.Contains(err.Error(), "CONFLICT") {
			t.Fatalf("pull: %v", err)
		}
		st := status(t, s, id, work)
		want := []FileStatus{{Path: "f", Index: "A", Worktree: "A", Conflict: true}}
		if st.Operation != "merge" || !reflect.DeepEqual(st.Files, want) {
			t.Fatalf("merging: %+v", st)
		}
		// Resolved as ours: nothing is left to stage, but the merge still needs a commit.
		writeFile(t, filepath.Join(work, "f"), "ours")
		must(t, s.Stage(id, work, []string{"f"}))
		if st := status(t, s, id, work); st.Operation != "merge" || len(st.Files) != 0 {
			t.Fatalf("resolved: %+v", st)
		}
		must(t, s.Commit(id, work, "", false))
		if got := git(t, work, "log", "-1", "--format=%B"); !strings.HasPrefix(got, "Merge branch") || strings.Contains(got, "#") {
			t.Fatalf("merge message = %q", got)
		}
		if st := status(t, s, id, work); st.Operation != "" {
			t.Fatalf("after the merge: %+v", st)
		}

		// The user's preference for rebasing is respected.
		git(t, work, "config", "pull.rebase", "true")
		git(t, work, "reset", "-q", "--hard", "HEAD~1")
		if err := s.Pull(id, work); err == nil {
			t.Fatal("expected a conflict while rebasing")
		}
		if st := status(t, s, id, work); st.Operation != "rebase" || st.Branch != "" {
			t.Fatalf("rebasing: %+v", st)
		}
	})
}

// clones creates a repository with one commit and two clones of it, in dir.
func clones(t *testing.T, dir string) (work, other string) {
	t.Helper()
	work, other = filepath.Join(dir, "work"), filepath.Join(dir, "other")
	git(t, dir, "init", "-q", "--bare", "origin.git")
	git(t, dir, "clone", "-q", "origin.git", "other")
	commitFile(t, other, "README", "hi")
	git(t, other, "push", "-q")
	git(t, dir, "clone", "-q", "origin.git", "work")
	return work, other
}

func commitFile(t *testing.T, dir, name, content string) {
	t.Helper()
	writeFile(t, filepath.Join(dir, name), content)
	git(t, dir, "add", "-A")
	git(t, dir, "commit", "-q", "-m", name)
}

func git(t *testing.T, dir string, args ...string) string {
	t.Helper()
	cmd := exec.Command("git", args...)
	cmd.Dir = dir
	out, err := cmd.CombinedOutput()
	if err != nil {
		t.Fatalf("git %v: %v\n%s", args, err, out)
	}
	return strings.TrimSpace(string(out))
}

func status(t *testing.T, s *Service, id, dir string) Status {
	t.Helper()
	st, err := s.Status(id, dir)
	must(t, err)
	if !st.Repo {
		t.Fatalf("%s is not in a repository", dir)
	}
	return st
}

func writeFile(t *testing.T, p, content string) {
	t.Helper()
	must(t, os.WriteFile(p, []byte(content), 0o644))
}

func must(t *testing.T, err error) {
	t.Helper()
	if err != nil {
		t.Fatal(err)
	}
}
