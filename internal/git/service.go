// Package git runs git in the open folder, on a remote host over SSH or on this Mac.
package git

import (
	"context"
	"errors"
	"fmt"
	"slices"
	"strconv"
	"strings"
	"time"

	"github.com/vaclovas2020/matrix/internal/remotefs"
	"github.com/vaclovas2020/matrix/internal/sshconn"
)

const (
	queryTimeout = time.Minute
	// Pushes can be large and commit hooks slow.
	actionTimeout = 15 * time.Minute
	// Pulling and pushing wait for a fetch that is still running, so it can't hang for long.
	fetchTimeout = 2 * time.Minute
)

// FileStatus is a changed file. Index and Worktree are git's one-letter status codes, empty
// when that side has no change.
type FileStatus struct {
	Path string `json:"path"` // relative to the repository root
	// OrigPath is the old path of a renamed file.
	OrigPath string `json:"origPath"`
	Index    string `json:"index"`
	Worktree string `json:"worktree"` // "?" for untracked files
	Conflict bool   `json:"conflict"`
}

// Status describes the repository that contains the open folder.
type Status struct {
	// Repo is false if the folder isn't in a git repository; nothing else is set then.
	Repo bool   `json:"repo"`
	Root string `json:"root"`
	// Branch is empty when HEAD is detached.
	Branch string `json:"branch"`
	Commit string `json:"commit"` // short hash; empty before the first commit
	// Upstream is empty if the branch has none yet, or if it's gone from the remote.
	Upstream string `json:"upstream"`
	Ahead    int    `json:"ahead"`
	Behind   int    `json:"behind"`
	// HasRemote is false if there is nowhere to publish a branch to.
	HasRemote bool `json:"hasRemote"`
	// Operation is "merge" or "rebase" while one is waiting to be finished.
	Operation string       `json:"operation"`
	Files     []FileStatus `json:"files"`
	// Ignored lists ignored files and folders, relative to the repository root. An ignored
	// folder stands for everything in it.
	Ignored []string `json:"ignored"`
}

// Branch is a local branch, or a remote one that has no local counterpart yet.
type Branch struct {
	Name   string `json:"name"` // remote branches include the remote: "origin/main"
	Remote bool   `json:"remote"`
}

// Service is the Wails-bound git service. Methods take the connection ID (or
// remotefs.LocalID) and a folder inside the repository.
type Service struct {
	reg *sshconn.Registry
}

// NewService creates the git service.
func NewService(reg *sshconn.Registry) *Service { return &Service{reg: reg} }

// Status reports the branch and changed files of the repository containing dir.
func (s *Service) Status(connID, dir string) (Status, error) {
	r, err := s.repo(connID, dir)
	if err != nil {
		return Status{}, err
	}
	return r.status()
}

// Stage adds files to the next commit; no paths means everything.
func (s *Service) Stage(connID, root string, paths []string) error {
	r, err := s.repo(connID, root)
	if err != nil {
		return err
	}
	return r.stage(paths)
}

// Unstage takes files out of the next commit; no paths means everything. Files on disk
// are not touched.
func (s *Service) Unstage(connID, root string, paths []string) error {
	r, err := s.repo(connID, root)
	if err != nil {
		return err
	}
	return r.unstage(paths)
}

// Commit commits the staged files, or every change if all is set. An empty message is only
// accepted while merging, where git has prepared one.
func (s *Service) Commit(connID, root, message string, all bool) error {
	r, err := s.repo(connID, root)
	if err != nil {
		return err
	}
	return r.commit(message, all)
}

// Fetch updates what is known about the branches of every remote, and forgets those that
// were deleted there. Local branches and files are not touched.
func (s *Service) Fetch(connID, root string) error {
	r, err := s.repo(connID, root)
	if err != nil {
		return err
	}
	return r.fetch()
}

// Pull fetches and integrates the upstream branch.
func (s *Service) Pull(connID, root string) error {
	r, err := s.repo(connID, root)
	if err != nil {
		return err
	}
	return r.pull()
}

// Push uploads the current branch, creating it on the remote if it has no upstream.
func (s *Service) Push(connID, root string) error {
	r, err := s.repo(connID, root)
	if err != nil {
		return err
	}
	return r.push()
}

// Branches lists branches to switch to, most recently used first, local before remote.
func (s *Service) Branches(connID, root string) ([]Branch, error) {
	r, err := s.repo(connID, root)
	if err != nil {
		return nil, err
	}
	return r.branches()
}

// Switch checks out a branch. A remote branch gets a local one that tracks it.
func (s *Service) Switch(connID, root string, branch Branch) error {
	r, err := s.repo(connID, root)
	if err != nil {
		return err
	}
	return r.switchTo(branch)
}

// CreateBranch creates a branch at the current commit and switches to it.
func (s *Service) CreateBranch(connID, root, name string) error {
	r, err := s.repo(connID, root)
	if err != nil {
		return err
	}
	return r.createBranch(name)
}

func (s *Service) repo(connID, dir string) (repo, error) {
	if connID == remotefs.LocalID {
		return repo{localRunner{}, dir}, nil
	}
	c, err := s.reg.Get(connID)
	if err != nil {
		return repo{}, err
	}
	return repo{remoteRunner{c}, dir}, nil
}

// --- implementation ---

type repo struct {
	runner
	dir string
}

// query runs a command that only reads the repository. Messages are in English because
// status looks at them.
func (r repo) query(args ...string) (string, error) {
	ctx, cancel := context.WithTimeout(context.Background(), queryTimeout)
	defer cancel()
	return r.run(ctx, []string{noPrompt, noLocks, "LC_ALL=C"}, "", append([]string{"-C", r.dir}, args...)...)
}

func (r repo) action(stdin string, args ...string) error {
	return r.actionFor(actionTimeout, stdin, args...)
}

func (r repo) actionFor(timeout time.Duration, stdin string, args ...string) error {
	ctx, cancel := context.WithTimeout(context.Background(), timeout)
	defer cancel()
	_, err := r.run(ctx, []string{noPrompt}, stdin, append([]string{"-C", r.dir}, args...)...)
	return err
}

func (r repo) status() (Status, error) {
	root, err := r.query("rev-parse", "--show-toplevel")
	var ge *gitError
	if errors.As(err, &ge) && strings.Contains(ge.output, "not a git repository") {
		return Status{}, nil
	}
	if err != nil {
		return Status{}, err
	}
	r.dir = strings.TrimSuffix(root, "\n")
	out, err := r.query("status", "--porcelain=v2", "--branch", "--untracked-files=all", "--ignored=matching", "-z")
	if err != nil {
		return Status{}, err
	}
	st, err := parseStatus(out)
	if err != nil {
		return Status{}, err
	}
	st.Repo, st.Root = true, r.dir

	st.HasRemote = st.Upstream != ""
	if !st.HasRemote {
		remotes, err := r.query("remote")
		if err != nil {
			return Status{}, err
		}
		st.HasRemote = strings.TrimSpace(remotes) != ""
	}

	// HEAD is detached during a rebase, and on a branch during a merge.
	ref, operation := "MERGE_HEAD", "merge"
	if st.Branch == "" {
		ref, operation = "REBASE_HEAD", "rebase"
	}
	if _, err := r.query("rev-parse", "--quiet", "--verify", ref); err == nil {
		st.Operation = operation
	}
	return st, nil
}

// parseStatus reads `git status --porcelain=v2 --branch --ignored -z`.
func parseStatus(out string) (Status, error) {
	st := Status{Files: []FileStatus{}, Ignored: []string{}}
	upstream := ""
	records := strings.Split(strings.TrimSuffix(out, "\x00"), "\x00")
	for i := 0; i < len(records); i++ {
		rec := records[i]
		if rec == "" {
			continue
		}
		// fields splits a record whose last field, the path, may contain spaces.
		fields := func(n int) ([]string, error) {
			f := strings.SplitN(rec, " ", n)
			if len(f) != n || len(f[1]) != 2 {
				return nil, fmt.Errorf("unexpected git status output: %q", rec)
			}
			return f, nil
		}
		switch rec[0] {
		case '#':
			key, value, _ := strings.Cut(strings.TrimPrefix(rec, "# "), " ")
			switch key {
			case "branch.oid":
				if value != "(initial)" {
					st.Commit = value[:min(7, len(value))]
				}
			case "branch.head":
				if value != "(detached)" {
					st.Branch = value
				}
			case "branch.upstream":
				upstream = value
			case "branch.ab": // only present if the upstream exists
				ahead, behind, _ := strings.Cut(value, " ")
				st.Upstream = upstream
				st.Ahead, _ = strconv.Atoi(strings.TrimPrefix(ahead, "+"))
				st.Behind, _ = strconv.Atoi(strings.TrimPrefix(behind, "-"))
			}
		case '1':
			f, err := fields(9)
			if err != nil {
				return Status{}, err
			}
			st.Files = append(st.Files, FileStatus{Path: f[8], Index: code(f[1][0]), Worktree: code(f[1][1])})
		case '2': // renamed; the old path is the next record
			f, err := fields(10)
			if err != nil {
				return Status{}, err
			}
			i++
			if i == len(records) {
				return Status{}, fmt.Errorf("unexpected git status output: %q", rec)
			}
			st.Files = append(st.Files, FileStatus{
				Path: f[9], OrigPath: records[i], Index: code(f[1][0]), Worktree: code(f[1][1]),
			})
		case 'u':
			f, err := fields(11)
			if err != nil {
				return Status{}, err
			}
			st.Files = append(st.Files, FileStatus{
				Path: f[10], Index: code(f[1][0]), Worktree: code(f[1][1]), Conflict: true,
			})
		case '?':
			st.Files = append(st.Files, FileStatus{Path: rec[2:], Worktree: "?"})
		case '!':
			st.Ignored = append(st.Ignored, strings.TrimSuffix(rec[2:], "/"))
		}
	}
	return st, nil
}

func code(c byte) string {
	if c == '.' {
		return ""
	}
	return string(c)
}

func (r repo) stage(paths []string) error {
	// Literal, so that a file named "*.txt" means only that file.
	return r.action("", append([]string{"--literal-pathspecs", "add", "-A", "--"}, paths...)...)
}

func (r repo) unstage(paths []string) error {
	return r.action("", append([]string{"--literal-pathspecs", "reset", "-q", "--"}, paths...)...)
}

func (r repo) commit(message string, all bool) error {
	if all {
		if err := r.stage(nil); err != nil {
			return err
		}
	}
	if strings.TrimSpace(message) != "" {
		return r.action(message, "commit", "-F", "-")
	}
	if _, err := r.query("rev-parse", "--quiet", "--verify", "MERGE_HEAD"); err != nil {
		return errors.New("enter a commit message")
	}
	// Strip drops the commented list of conflicts from the prepared message.
	return r.action("", "commit", "--no-edit", "--cleanup=strip")
}

func (r repo) fetch() error {
	return r.actionFor(fetchTimeout, "", "fetch", "--all", "--prune", "--quiet")
}

func (r repo) pull() error {
	args := []string{"pull", "--prune"}
	// Without a preference git refuses to pull diverged branches, so merge them then.
	_, err := r.query("config", "--get-regexp", `^(pull\.(rebase|ff)|branch\..*\.rebase)$`)
	var ge *gitError
	if errors.As(err, &ge) && ge.code == 1 {
		args = append(args, "--no-rebase")
	}
	return r.action("", args...)
}

func (r repo) push() error {
	st, err := r.status()
	if err != nil {
		return err
	}
	if st.Branch == "" {
		return errors.New("switch to a branch before pushing")
	}
	if st.Upstream != "" {
		return r.action("", "push")
	}
	out, err := r.query("remote")
	if err != nil {
		return err
	}
	remotes := strings.Fields(out)
	if len(remotes) == 0 {
		return errors.New("this repository has no remote to push to (add one with: git remote add origin <url>)")
	}
	remote := remotes[0]
	if slices.Contains(remotes, "origin") {
		remote = "origin"
	}
	// Set if the branch had an upstream that is gone now.
	if out, err := r.query("config", "branch."+st.Branch+".remote"); err == nil {
		if v := strings.TrimSpace(out); slices.Contains(remotes, v) {
			remote = v
		}
	}
	return r.action("", "push", "--set-upstream", remote, "HEAD")
}

func (r repo) branches() ([]Branch, error) {
	// Ref names can't contain spaces. Symbolic refs (origin/HEAD) are left out.
	out, err := r.query("for-each-ref", "--sort=-committerdate", "--format=%(refname) %(symref)", "refs/heads", "refs/remotes")
	if err != nil {
		return nil, err
	}
	local, remote := []Branch{}, []Branch{}
	for line := range strings.Lines(out) {
		ref, symref, _ := strings.Cut(strings.TrimSuffix(line, "\n"), " ")
		if name, ok := strings.CutPrefix(ref, "refs/heads/"); ok {
			local = append(local, Branch{Name: name})
		} else if name, ok := strings.CutPrefix(ref, "refs/remotes/"); ok && symref == "" {
			remote = append(remote, Branch{Name: name, Remote: true})
		}
	}
	remote = slices.DeleteFunc(remote, func(b Branch) bool {
		_, short, _ := strings.Cut(b.Name, "/")
		return slices.Contains(local, Branch{Name: short})
	})
	return append(local, remote...), nil
}

func (r repo) switchTo(b Branch) error {
	if strings.HasPrefix(b.Name, "-") {
		return fmt.Errorf("invalid branch name %q", b.Name)
	}
	if b.Remote {
		return r.action("", "checkout", "--track", b.Name)
	}
	return r.action("", "checkout", b.Name, "--")
}

func (r repo) createBranch(name string) error {
	if strings.HasPrefix(name, "-") {
		return fmt.Errorf("invalid branch name %q", name)
	}
	return r.action("", "checkout", "-b", name)
}
