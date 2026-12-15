package git

import (
	"context"
	"os"
	"os/exec"
	"path/filepath"
	"reflect"
	"slices"
	"strings"
	"testing"
	"time"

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
	res := svc.Connect(context.Background(), sshconn.ConnectRequest{Host: "127.0.0.1", Port: srv.Port, User: "alice", Password: "pw"})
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
		if got, want := branches(), []Branch{{Name: "main", Default: true}, {Name: "origin/feature/one", Remote: true}}; !slices.Equal(got, want) {
			t.Fatalf("got %v, want %v", got, want)
		}
		must(t, s.Switch(id, work, Branch{Name: "origin/feature/one", Remote: true}))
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

func TestTags(t *testing.T) {
	eachHost(t, func(t *testing.T, s *Service, id, dir string) {
		work, _ := clones(t, dir)
		// An annotated tag from 2020, named so that sorting by name would put it last.
		cmd := exec.Command("git", "tag", "-a", "-m", "old", "z-old")
		cmd.Dir = work
		cmd.Env = append(os.Environ(), "GIT_COMMITTER_DATE=2020-01-01T00:00:00Z")
		if out, err := cmd.CombinedOutput(); err != nil {
			t.Fatalf("tag: %v\n%s", err, out)
		}
		commitFile(t, work, "two", "2")
		git(t, work, "tag", "a-new")
		// A branch with the same name as a tag, on another commit.
		git(t, work, "branch", "z-old")

		got, err := s.Branches(id, work)
		must(t, err)
		want := []Branch{{Name: "main", Default: true}, {Name: "z-old"}, {Name: "a-new", Tag: true}, {Name: "z-old", Tag: true}}
		if !slices.Equal(got, want) {
			t.Fatalf("got %v, want %v", got, want)
		}

		must(t, s.Switch(id, work, Branch{Name: "z-old", Tag: true}))
		st := status(t, s, id, work)
		if st.Branch != "" || st.Tag != "z-old" || st.Commit != git(t, work, "rev-parse", "--short", "refs/tags/z-old^{commit}") {
			t.Fatalf("after switching to a tag: %+v", st)
		}
		// Detached, but not at a tag.
		git(t, work, "checkout", "-q", "--detach", "main~0")
		commitFile(t, work, "three", "3")
		if st := status(t, s, id, work); st.Branch != "" || st.Tag != "" {
			t.Fatalf("detached without a tag: %+v", st)
		}
		if err := s.Switch(id, work, Branch{Name: "-x", Tag: true}); err == nil {
			t.Fatal("switched to an option")
		}
	})
}

func TestDeleteTag(t *testing.T) {
	eachHost(t, func(t *testing.T, s *Service, id, dir string) {
		work, other := clones(t, dir)
		del := func(name string) DeletedTag {
			t.Helper()
			d, err := s.DeleteTag(id, work, name)
			must(t, err)
			if b, _ := s.Branches(id, work); slices.Contains(b, Branch{Name: name, Tag: true}) {
				t.Fatalf("%s still listed: %v", name, b)
			}
			return d
		}

		// Never pushed: nothing on the remote to offer.
		git(t, work, "tag", "local")
		if d := del("local"); len(d.Remotes) != 0 {
			t.Fatalf("deleting a local tag: %+v", d)
		}

		// Pushed: the remote still has it, until that is deleted too.
		git(t, work, "tag", "v1")
		git(t, work, "push", "-q", "origin", "v1")
		d := del("v1")
		if !slices.Equal(d.Remotes, []string{"origin"}) {
			t.Fatalf("remotes = %v", d.Remotes)
		}
		must(t, s.DeleteRemoteTag(id, work, "origin", "v1"))
		if out := git(t, other, "ls-remote", "--tags", "origin", "v1"); out != "" {
			t.Fatalf("still on the remote: %q", out)
		}

		// Deleted on the remote by someone else: not offered.
		git(t, work, "tag", "gone")
		git(t, work, "push", "-q", "origin", "gone")
		git(t, other, "push", "-q", "origin", ":refs/tags/gone")
		if d := del("gone"); len(d.Remotes) != 0 {
			t.Fatalf("offered a tag the remote no longer has: %+v", d)
		}

		if _, err := s.DeleteTag(id, work, "missing"); err == nil {
			t.Fatal("deleted a tag that doesn't exist")
		}
		for _, name := range []string{"", "-d"} {
			if _, err := s.DeleteTag(id, work, name); err == nil {
				t.Fatalf("deleted tag %q", name)
			}
		}
		for _, args := range [][2]string{{"origin", "--all"}, {"--all", "v1"}, {"", "v1"}} {
			if err := s.DeleteRemoteTag(id, work, args[0], args[1]); err == nil {
				t.Fatalf("accepted remote tag %q", args)
			}
		}
	})
}

func TestLog(t *testing.T) {
	eachHost(t, func(t *testing.T, s *Service, id, dir string) {
		git(t, dir, "init", "-q")
		if got, err := s.Log(id, dir, 10); err != nil || len(got) != 0 {
			t.Fatalf("before the first commit: %v %v", got, err)
		}
		commitFile(t, dir, "a", "1")
		writeFile(t, filepath.Join(dir, "b"), "2")
		git(t, dir, "add", "-A")
		git(t, dir, "commit", "-q", "-m", "Second, with a body\n\nIt has\x1e odd\tcharacters.\n")
		git(t, dir, "tag", "v1")
		commitFile(t, dir, "c", "3")

		got, err := s.Log(id, dir, 10)
		must(t, err)
		if len(got) != 3 {
			t.Fatalf("got %d commits: %+v", len(got), got)
		}
		top, second := got[0], got[1]
		if top.Subject != "c" || !slices.Equal(top.Refs, []string{"HEAD -> main"}) || top.Author != "Test" ||
			top.Email != "test@example.com" || len(top.Hash) != 40 || !strings.HasPrefix(top.Hash, top.ShortHash) ||
			time.Since(time.Unix(top.Time, 0)) > time.Hour {
			t.Fatalf("newest: %+v", top)
		}
		if second.Subject != "Second, with a body" || second.Body != "It has\x1e odd\tcharacters." ||
			!slices.Equal(second.Refs, []string{"tag: v1"}) {
			t.Fatalf("second: %+v", second)
		}

		page, err := s.Log(id, dir, 2)
		must(t, err)
		if len(page) != 2 || page[1].Subject != "Second, with a body" {
			t.Fatalf("limited to 2: %+v", page)
		}
		if _, err := s.Log(id, dir, 0); err == nil {
			t.Fatal("accepted no limit")
		}
	})
}

func TestCommitFiles(t *testing.T) {
	eachHost(t, func(t *testing.T, s *Service, id, dir string) {
		git(t, dir, "init", "-q")
		writeFile(t, filepath.Join(dir, "keep.txt"), "one\ntwo\nthree\nfour\nfive\n")
		writeFile(t, filepath.Join(dir, "gone.txt"), "x\n")
		writeFile(t, filepath.Join(dir, "old name.txt"), "a\nb\nc\nd\ne\nf\n")
		git(t, dir, "add", "-A")
		git(t, dir, "commit", "-q", "-m", "first")
		first := git(t, dir, "rev-parse", "HEAD")

		writeFile(t, filepath.Join(dir, "keep.txt"), "one\nTWO\nthree\nfour\nfive\nsix\n")
		must(t, os.Remove(filepath.Join(dir, "gone.txt")))
		git(t, dir, "mv", "old name.txt", "new name.txt")
		writeFile(t, filepath.Join(dir, "bin"), "\x00\x01")
		git(t, dir, "add", "-A")
		git(t, dir, "commit", "-q", "-m", "second")
		second := git(t, dir, "rev-parse", "--short", "HEAD")

		files := func(hash string) []CommitFile {
			t.Helper()
			f, err := s.CommitFiles(id, dir, hash)
			must(t, err)
			return f
		}
		want := []CommitFile{
			{Path: "gone.txt", Status: "A", Added: 1},
			{Path: "keep.txt", Status: "A", Added: 5},
			{Path: "old name.txt", Status: "A", Added: 6},
		}
		if got := files(first); !slices.Equal(got, want) {
			t.Fatalf("first commit:\n got %+v\nwant %+v", got, want)
		}
		want = []CommitFile{
			{Path: "bin", Status: "A", Added: -1, Deleted: -1},
			{Path: "gone.txt", Status: "D", Deleted: 1},
			{Path: "keep.txt", Status: "M", Added: 2, Deleted: 1},
			{Path: "new name.txt", OrigPath: "old name.txt", Status: "R"},
		}
		if got := files(second); !slices.Equal(got, want) {
			t.Fatalf("second commit:\n got %+v\nwant %+v", got, want)
		}

		// A merge shows what it brought in.
		git(t, dir, "checkout", "-q", "-b", "side", first)
		commitFile(t, dir, "side.txt", "s\n")
		git(t, dir, "checkout", "-q", "main")
		git(t, dir, "merge", "-q", "--no-edit", "side")
		if got, want := files(git(t, dir, "rev-parse", "HEAD")), []CommitFile{{Path: "side.txt", Status: "A", Added: 1}}; !slices.Equal(got, want) {
			t.Fatalf("merge: got %+v", got)
		}

		for _, bad := range []string{"--all", "HEAD", "abc", "zzzzzzz"} {
			if _, err := s.CommitFiles(id, dir, bad); err == nil {
				t.Fatalf("accepted %q", bad)
			}
		}

		diff := func(hash string, f CommitFile) FileDiff {
			t.Helper()
			d, err := s.CommitDiff(id, dir, hash, f)
			must(t, err)
			return d
		}
		for _, c := range []struct {
			hash string
			file CommitFile
			want FileDiff
		}{
			{first, CommitFile{Path: "keep.txt", Status: "A"}, FileDiff{Modified: "one\ntwo\nthree\nfour\nfive\n"}},
			{second, CommitFile{Path: "keep.txt", Status: "M"}, FileDiff{
				Original: "one\ntwo\nthree\nfour\nfive\n", Modified: "one\nTWO\nthree\nfour\nfive\nsix\n",
			}},
			{second, CommitFile{Path: "gone.txt", Status: "D"}, FileDiff{Original: "x\n"}},
			{second, CommitFile{Path: "new name.txt", OrigPath: "old name.txt", Status: "R"}, FileDiff{
				Original: "a\nb\nc\nd\ne\nf\n", Modified: "a\nb\nc\nd\ne\nf\n",
			}},
			{second, CommitFile{Path: "bin", Status: "A"}, FileDiff{Binary: true}},
		} {
			if got := diff(c.hash, c.file); got != c.want {
				t.Errorf("%s in %.7s:\n got %+v\nwant %+v", c.file.Path, c.hash, got, c.want)
			}
		}
		writeFile(t, filepath.Join(dir, "big"), strings.Repeat("x\n", maxDiffSize/2+1))
		git(t, dir, "add", "big")
		git(t, dir, "commit", "-q", "-m", "big")
		if got := diff(git(t, dir, "rev-parse", "HEAD"), CommitFile{Path: "big", Status: "A"}); !got.TooLarge || got.Modified != "" {
			t.Fatalf("large file: binary=%v tooLarge=%v, %d bytes", got.Binary, got.TooLarge, len(got.Modified))
		}
		if _, err := s.CommitDiff(id, dir, second, CommitFile{Path: "missing", Status: "M"}); err == nil {
			t.Fatal("read a file the commit doesn't have")
		}
		if _, err := s.CommitDiff(id, dir, "HEAD", CommitFile{Path: "keep.txt", Status: "M"}); err == nil {
			t.Fatal("accepted a ref instead of a hash")
		}
	})
}

func TestChangeDiff(t *testing.T) {
	eachHost(t, func(t *testing.T, s *Service, id, dir string) {
		git(t, dir, "init", "-q")
		diff := func(path string, staged bool) FileDiff {
			t.Helper()
			st := status(t, s, id, dir)
			for _, f := range st.Files {
				if f.Path == path && (staged && f.Index != "" || !staged && f.Worktree != "") {
					d, err := s.ChangeDiff(id, st.Root, f, staged)
					must(t, err)
					return d
				}
			}
			t.Fatalf("%s is not listed as staged=%v: %+v", path, staged, st.Files)
			return FileDiff{}
		}
		expect := func(path string, staged bool, want FileDiff) {
			t.Helper()
			if got := diff(path, staged); got != want {
				t.Errorf("%s, staged=%v:\n got %+v\nwant %+v", path, staged, got, want)
			}
		}

		// Before the first commit.
		writeFile(t, filepath.Join(dir, "a.txt"), "one\n")
		expect("a.txt", false, FileDiff{Modified: "one\n"})
		git(t, dir, "add", "a.txt")
		expect("a.txt", true, FileDiff{Modified: "one\n"})
		git(t, dir, "commit", "-q", "-m", "first")

		// Staged, then changed again.
		writeFile(t, filepath.Join(dir, "a.txt"), "two\n")
		git(t, dir, "add", "a.txt")
		writeFile(t, filepath.Join(dir, "a.txt"), "three\n")
		expect("a.txt", true, FileDiff{Original: "one\n", Modified: "two\n"})
		expect("a.txt", false, FileDiff{Original: "two\n", Modified: "three\n"})

		// Renamed and staged; deleted; binary.
		git(t, dir, "commit", "-q", "-am", "second")
		git(t, dir, "mv", "a.txt", "b.txt")
		expect("b.txt", true, FileDiff{Original: "three\n", Modified: "three\n"})
		git(t, dir, "commit", "-q", "-m", "renamed")
		must(t, os.Remove(filepath.Join(dir, "b.txt")))
		expect("b.txt", false, FileDiff{Original: "three\n"})
		writeFile(t, filepath.Join(dir, "bin"), "\x00\x01")
		expect("bin", false, FileDiff{Binary: true})

		st := status(t, s, id, dir)
		for _, p := range []string{"", "/etc/passwd", "../outside", "a/../../x"} {
			if _, err := s.ChangeDiff(id, st.Root, FileStatus{Path: p, Worktree: "M"}, false); err == nil {
				t.Errorf("read %q", p)
			}
		}
	})
}

func TestDefaultBranch(t *testing.T) {
	eachHost(t, func(t *testing.T, s *Service, id, dir string) {
		work, _ := clones(t, dir)
		git(t, work, "branch", "trunk")
		git(t, work, "checkout", "-q", "-b", "master")
		defaults := func() []string {
			t.Helper()
			b, err := s.Branches(id, work)
			must(t, err)
			var names []string
			for _, b := range b {
				if b.Default {
					names = append(names, b.Name)
				}
			}
			return names
		}

		// Where the remote's HEAD points.
		if got := defaults(); !slices.Equal(got, []string{"main"}) {
			t.Fatalf("defaults = %v", got)
		}
		if _, err := s.DeleteBranch(id, work, "main", true); err == nil || !strings.Contains(err.Error(), "default branch") {
			t.Fatalf("deleting the default branch: %v", err)
		}
		git(t, work, "push", "-q", "origin", "trunk")
		git(t, work, "remote", "set-head", "origin", "trunk")
		if got := defaults(); !slices.Equal(got, []string{"trunk"}) {
			t.Fatalf("defaults after set-head = %v", got)
		}

		// Without a remote HEAD, main and master.
		git(t, work, "remote", "set-head", "origin", "--delete")
		got := defaults()
		slices.Sort(got)
		if !slices.Equal(got, []string{"main", "master"}) {
			t.Fatalf("defaults without a remote HEAD = %v", got)
		}
	})
}

func TestDeleteBranch(t *testing.T) {
	eachHost(t, func(t *testing.T, s *Service, id, dir string) {
		work, other := clones(t, dir)
		del := func(name string, force bool) DeletedBranch {
			t.Helper()
			d, err := s.DeleteBranch(id, work, name, force)
			must(t, err)
			return d
		}
		hasLocal := func(name string) bool {
			t.Helper()
			b, err := s.Branches(id, work)
			must(t, err)
			return slices.Contains(b, Branch{Name: name})
		}

		// Never pushed: nothing on the remote to offer.
		git(t, work, "branch", "local")
		if d := del("local", false); d != (DeletedBranch{}) || hasLocal("local") {
			t.Fatalf("deleting a merged branch: %+v", d)
		}

		// Commits that are on no other branch are kept until forced.
		git(t, work, "checkout", "-q", "-b", "wip")
		commitFile(t, work, "wip", "1")
		git(t, work, "checkout", "-q", "main")
		if d := del("wip", false); !d.NotMerged || !hasLocal("wip") {
			t.Fatalf("deleted an unmerged branch: %+v", d)
		}
		if d := del("wip", true); d.NotMerged || hasLocal("wip") {
			t.Fatalf("forcing: %+v", d)
		}

		// Pushed: the remote still has it, until that is deleted too.
		git(t, work, "checkout", "-q", "-b", "topic")
		git(t, work, "push", "-q", "-u", "origin", "topic")
		git(t, work, "checkout", "-q", "main")
		d := del("topic", false)
		if want := (RemoteBranch{"origin", "topic"}); d.Remote == nil || *d.Remote != want {
			t.Fatalf("remote = %+v, want %+v", d.Remote, want)
		}
		must(t, s.DeleteRemoteBranch(id, work, *d.Remote))
		if out := git(t, other, "ls-remote", "--heads", "origin", "topic"); out != "" {
			t.Fatalf("still on the remote: %q", out)
		}
		if b, _ := s.Branches(id, work); slices.Contains(b, Branch{Name: "origin/topic", Remote: true}) {
			t.Fatalf("still listed: %v", b)
		}

		// Deleted on the remote by someone else, though still known here: not offered.
		git(t, work, "branch", "gone")
		git(t, work, "push", "-q", "origin", "gone")
		git(t, other, "push", "-q", "origin", ":gone")
		if d := del("gone", false); d.Remote != nil {
			t.Fatalf("offered a branch the remote no longer has: %+v", d.Remote)
		}

		if _, err := s.DeleteBranch(id, work, "main", true); err == nil {
			t.Fatal("deleted the checked out branch")
		}
		for _, name := range []string{"", "-D"} {
			if _, err := s.DeleteBranch(id, work, name, true); err == nil {
				t.Fatalf("deleted branch %q", name)
			}
		}
		if err := s.DeleteRemoteBranch(id, work, RemoteBranch{"origin", "--all"}); err == nil {
			t.Fatal("accepted an option as a branch")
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
		main, topic := Branch{Name: "main", Default: true}, Branch{Name: "origin/topic", Remote: true}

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

func TestFastForward(t *testing.T) {
	eachHost(t, func(t *testing.T, s *Service, id, dir string) {
		work, other := clones(t, dir)
		read := func(name string) string {
			t.Helper()
			data, err := os.ReadFile(filepath.Join(work, name))
			if err != nil {
				t.Fatal(err)
			}
			return string(data)
		}
		// theirs pushes a new version of a file and fetches it, as the app does first.
		theirs := func(text string) {
			t.Helper()
			commitFile(t, other, "theirs", text)
			git(t, other, "push", "-q")
			must(t, s.Fetch(id, work))
		}

		theirs("1")
		writeFile(t, filepath.Join(work, "draft"), "mine")
		must(t, s.FastForward(id, work))
		if st := status(t, s, id, work); st.Behind != 0 || read("theirs") != "1" || read("draft") != "mine" {
			t.Fatalf("after fast-forwarding: %+v", st)
		}
		must(t, s.FastForward(id, work)) // nothing new

		// refused checks that nothing changes when it can't be done.
		refused := func(why string) {
			t.Helper()
			head, files := git(t, work, "rev-parse", "HEAD"), git(t, work, "status", "--porcelain")
			if err := s.FastForward(id, work); err == nil {
				t.Fatalf("%s: expected an error", why)
			}
			if git(t, work, "rev-parse", "HEAD") != head || git(t, work, "status", "--porcelain") != files {
				t.Fatalf("%s: the repository changed", why)
			}
			if st := status(t, s, id, work); st.Operation != "" || st.Behind != 1 {
				t.Fatalf("%s: %+v", why, st)
			}
		}
		theirs("2")
		writeFile(t, filepath.Join(work, "theirs"), "mine")
		refused("a local change in the way")
		git(t, work, "config", "merge.autoStash", "true")
		refused("a local change in the way, with autostash")
		if got := read("theirs"); got != "mine" {
			t.Fatalf("the local change became %q", got)
		}
		git(t, work, "checkout", "-q", "--", "theirs")
		commitFile(t, work, "ours", "1")
		refused("a diverged branch")

		if err := s.FastForward("nope", work); err == nil {
			t.Fatal("expected an error without a connection")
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
