package git

import (
	"context"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/vaclovas2020/matrix/internal/remotefs"
	"github.com/vaclovas2020/matrix/internal/sshconn"
)

func TestUnknownConnection(t *testing.T) {
	s := NewService(sshconn.NewRegistry())
	const id, dir = "closed", "/repo"
	errs := map[string]error{}
	_, errs["Status"] = s.Status(id, dir)
	errs["Stage"] = s.Stage(id, dir, nil)
	errs["Unstage"] = s.Unstage(id, dir, nil)
	errs["Commit"] = s.Commit(id, dir, "m", false)
	errs["Fetch"] = s.Fetch(id, dir)
	errs["Pull"] = s.Pull(id, dir)
	errs["Push"] = s.Push(id, dir)
	_, errs["Branches"] = s.Branches(id, dir)
	errs["Switch"] = s.Switch(id, dir, Branch{Name: "main"})
	errs["CreateBranch"] = s.CreateBranch(id, dir, "topic")
	_, errs["Log"] = s.Log(id, dir, 10)
	_, errs["CommitFiles"] = s.CommitFiles(id, dir, "HEAD")
	_, errs["CommitDiff"] = s.CommitDiff(id, dir, "HEAD", CommitFile{Path: "f"})
	_, errs["ChangeDiff"] = s.ChangeDiff(id, dir, FileStatus{Path: "f"}, false)
	_, errs["DeleteBranch"] = s.DeleteBranch(id, dir, "topic", false)
	errs["DeleteRemoteBranch"] = s.DeleteRemoteBranch(id, dir, RemoteBranch{Remote: "origin", Name: "topic"})
	for name, err := range errs {
		if err == nil || !strings.Contains(err.Error(), "not connected") {
			t.Errorf("%s: %v", name, err)
		}
	}
}

func TestInvalidArguments(t *testing.T) {
	s := NewService(sshconn.NewRegistry())
	dir := t.TempDir()
	id := remotefs.LocalID
	for _, p := range []string{"", "/etc/passwd", "a/../../secret", ".."} {
		if _, err := s.ChangeDiff(id, dir, FileStatus{Path: p, Worktree: "M"}, false); err == nil || !strings.Contains(err.Error(), "invalid path") {
			t.Errorf("ChangeDiff(%q): %v", p, err)
		}
	}
	if err := s.Switch(id, dir, Branch{Name: "-f"}); err == nil || !strings.Contains(err.Error(), "invalid branch name") {
		t.Errorf("Switch: %v", err)
	}
	if err := s.CreateBranch(id, dir, "--orphan"); err == nil || !strings.Contains(err.Error(), "invalid branch name") {
		t.Errorf("CreateBranch: %v", err)
	}
	for _, b := range []RemoteBranch{{Remote: "", Name: "x"}, {Remote: "origin", Name: ""}, {Remote: "-o", Name: "x"}, {Remote: "origin", Name: "--all"}} {
		if err := s.DeleteRemoteBranch(id, dir, b); err == nil || !strings.Contains(err.Error(), "invalid remote branch") {
			t.Errorf("DeleteRemoteBranch(%+v): %v", b, err)
		}
	}
	if _, err := s.Log(id, dir, 0); err == nil || !strings.Contains(err.Error(), "invalid limit") {
		t.Errorf("Log with no limit: %v", err)
	}
}

func TestGitErrorWithoutOutput(t *testing.T) {
	if got := (&gitError{code: 3}).Error(); got != "git failed with exit status 3" {
		t.Fatalf("got %q", got)
	}
	if got := (&gitError{code: 3, output: "fatal: x"}).Error(); got != "fatal: x" {
		t.Fatalf("got %q", got)
	}
}

func TestRunnerFailures(t *testing.T) {
	eachHost(t, func(t *testing.T, s *Service, id, dir string) {
		r, err := s.repo(id, dir)
		must(t, err)
		ctx := context.Background()

		// No git in PATH.
		if _, err := r.run(ctx, []string{"PATH=/nonexistent"}, "", "version"); err == nil || !strings.Contains(err.Error(), "not installed") {
			t.Errorf("without git: %v", err)
		}

		// Git runs too long.
		short, cancel := context.WithTimeout(ctx, 200*time.Millisecond)
		defer cancel()
		start := time.Now()
		_, err = r.run(short, nil, "", "-c", "alias.slow=!sleep 5", "slow")
		if err == nil || !strings.Contains(err.Error(), "took too long") {
			t.Errorf("slow git: %v", err)
		}
		if took := time.Since(start); took > 3*time.Second {
			t.Errorf("stopping slow git took %v", took)
		}

		// The folder doesn't exist: a git error, not "no repository".
		missing := filepath.Join(dir, "missing")
		if _, err := s.Status(id, missing); err == nil {
			t.Error("status of a missing folder")
		}
		if err := s.Push(id, missing); err == nil {
			t.Error("push from a missing folder")
		}
	})
}

func TestRemoteRunnerOnClosedConnection(t *testing.T) {
	home := t.TempDir()
	t.Setenv("HOME", home)
	t.Setenv("SSH_AUTH_SOCK", "")
	reg := sshconn.NewRegistry()
	id := connect(t, reg, home)
	c, err := reg.Get(id)
	must(t, err)
	_ = c.Client.Close()
	if _, err := NewService(reg).Status(id, home); err == nil {
		t.Fatal("ran git on a closed connection")
	}
}

func TestPushAndCommitNeedMore(t *testing.T) {
	eachHost(t, func(t *testing.T, s *Service, id, dir string) {
		work, _ := clones(t, dir)

		if err := s.Commit(id, work, "  ", false); err == nil || !strings.Contains(err.Error(), "enter a commit message") {
			t.Errorf("commit without a message: %v", err)
		}

		git(t, work, "checkout", "-q", "--detach")
		if err := s.Push(id, work); err == nil || !strings.Contains(err.Error(), "switch to a branch") {
			t.Errorf("push without a branch: %v", err)
		}
	})
}

func TestPushReturnsToTheRemoteTheBranchCameFrom(t *testing.T) {
	eachHost(t, func(t *testing.T, s *Service, id, dir string) {
		work, _ := clones(t, dir)
		git(t, dir, "init", "-q", "--bare", "fork.git")
		git(t, work, "remote", "add", "fork", filepath.Join(dir, "fork.git"))
		git(t, work, "checkout", "-q", "-b", "topic")
		commitFile(t, work, "t", "1")
		git(t, work, "push", "-q", "-u", "fork", "topic")
		// The upstream branch is deleted, but the branch still names its remote.
		git(t, work, "push", "-q", "fork", "--delete", "topic")
		git(t, work, "fetch", "-q", "--prune", "fork")

		must(t, s.Push(id, work))
		if st := status(t, s, id, work); st.Upstream != "fork/topic" {
			t.Fatalf("pushed to %q, want fork/topic", st.Upstream)
		}
	})
}

func TestDeleteBranchFindsItOnOriginFirst(t *testing.T) {
	eachHost(t, func(t *testing.T, s *Service, id, dir string) {
		work, _ := clones(t, dir)
		git(t, dir, "init", "-q", "--bare", "fork.git")
		// Added after origin, but listed first by name.
		git(t, work, "remote", "add", "a-fork", filepath.Join(dir, "fork.git"))
		git(t, work, "checkout", "-q", "-b", "topic")
		commitFile(t, work, "t", "1")
		git(t, work, "push", "-q", "a-fork", "topic")
		git(t, work, "push", "-q", "origin", "topic")
		git(t, work, "checkout", "-q", "main")

		// Forced: topic has a commit that main doesn't.
		got, err := s.DeleteBranch(id, work, "topic", true)
		must(t, err)
		if got.Remote == nil || *got.Remote != (RemoteBranch{Remote: "origin", Name: "topic"}) {
			t.Fatalf("remote branch %+v, want origin/topic", got.Remote)
		}
	})
}
