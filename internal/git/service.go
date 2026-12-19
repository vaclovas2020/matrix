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
	// Tag names a tag that HEAD is detached at, if any. Empty while rebasing.
	Tag    string `json:"tag"`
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

// Branch is a local branch, a remote one that has no local counterpart yet, or a tag.
type Branch struct {
	Name   string `json:"name"` // remote branches include the remote: "origin/main"
	Remote bool   `json:"remote"`
	// Tag is set for a tag. Switching to it detaches HEAD there.
	Tag bool `json:"tag"`
	// Default marks the local branch that a remote's HEAD points at, such as main. Usually it's
	// protected on the remote too, so it can't be deleted here. Without a remote HEAD, as in a
	// repository that was pushed rather than cloned, main and master count as default.
	Default bool `json:"default"`
}

// Commit is one entry of the history.
type Commit struct {
	Hash      string `json:"hash"`
	ShortHash string `json:"shortHash"`
	Author    string `json:"author"`
	Email     string `json:"email"`
	Time      int64  `json:"time"` // author date, Unix seconds
	Subject   string `json:"subject"`
	Body      string `json:"body"`
	// Refs are the branches and tags that point at the commit: "HEAD -> main", "origin/main", "tag: v1".
	Refs []string `json:"refs"`
}

// CommitFile is a file a commit changed.
type CommitFile struct {
	Path string `json:"path"` // relative to the repository root
	// OrigPath is the old path of a renamed or copied file.
	OrigPath string `json:"origPath"`
	// Status is git's one-letter code: A, M, D, R, C or T.
	Status string `json:"status"`
	// Added and Deleted count lines; both are -1 for binary files.
	Added   int `json:"added"`
	Deleted int `json:"deleted"`
}

// FileDiff is a file before and after a commit. A side the file is missing from is empty.
type FileDiff struct {
	Original string `json:"original"`
	Modified string `json:"modified"`
	// Binary or TooLarge is set, and the text left out, if it can't be shown as text.
	Binary   bool `json:"binary"`
	TooLarge bool `json:"tooLarge"`
}

// maxDiffSize is the largest file shown in a diff, on either side.
const maxDiffSize = 5 << 20

// RemoteBranch is a branch on a remote.
type RemoteBranch struct {
	Remote string `json:"remote"`
	Name   string `json:"name"` // without the remote: "main"
}

// DeletedBranch is what DeleteBranch did.
type DeletedBranch struct {
	// NotMerged is set, and nothing deleted, if deleting the branch would lose commits that
	// are on no other branch. Delete it with force then.
	NotMerged bool `json:"notMerged"`
	// Remote is the branch the deleted one was pushed to or came from, if the remote still
	// has it.
	Remote *RemoteBranch `json:"remote"`
}

// DeletedTag is what DeleteTag did.
type DeletedTag struct {
	// Remotes still have the tag, as far as they could be asked.
	Remotes []string `json:"remotes"`
}

// Service is the Wails-bound git service. Methods take the connection ID (or
// remotefs.LocalID) and a folder inside the repository.
type Service struct {
	reg *sshconn.Registry
	// fs reads files in the working tree.
	fs *remotefs.Service
}

// NewService creates the git service.
func NewService(reg *sshconn.Registry) *Service {
	return &Service{reg: reg, fs: remotefs.NewService(reg)}
}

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

// FastForward moves the current branch, and the files on disk, to what the last fetch found
// on its upstream. It fails and changes nothing if that takes a merge or a rebase, or would
// overwrite uncommitted changes. Unlike Pull, it never leaves conflicts behind.
func (s *Service) FastForward(connID, root string) error {
	r, err := s.repo(connID, root)
	if err != nil {
		return err
	}
	return r.fastForward()
}

// Push uploads the current branch, creating it on the remote if it has no upstream.
func (s *Service) Push(connID, root string) error {
	r, err := s.repo(connID, root)
	if err != nil {
		return err
	}
	return r.push()
}

// Branches lists branches to switch to, most recently used first, local before remote, and
// then the tags, newest first.
func (s *Service) Branches(connID, root string) ([]Branch, error) {
	r, err := s.repo(connID, root)
	if err != nil {
		return nil, err
	}
	branches, err := r.branches()
	if err != nil {
		return nil, err
	}
	tags, err := r.tags()
	if err != nil {
		return nil, err
	}
	return append(branches, tags...), nil
}

// Switch checks out a branch. A remote branch gets a local one that tracks it. A tag is
// checked out as a detached HEAD.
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

// Log lists the newest commits that lead to HEAD, at most limit of them.
func (s *Service) Log(connID, root string, limit int) ([]Commit, error) {
	r, err := s.repo(connID, root)
	if err != nil {
		return nil, err
	}
	return r.log(limit)
}

// CommitFiles lists the files a commit changed. A merge is compared with its first parent:
// what it brought into the branch.
func (s *Service) CommitFiles(connID, root, hash string) ([]CommitFile, error) {
	r, err := s.repo(connID, root)
	if err != nil {
		return nil, err
	}
	return r.commitFiles(hash)
}

// CommitDiff reads a file that a commit changed, as CommitFiles listed it, before and after
// the commit. Before means in the first parent.
func (s *Service) CommitDiff(connID, root, hash string, file CommitFile) (FileDiff, error) {
	r, err := s.repo(connID, root)
	if err != nil {
		return FileDiff{}, err
	}
	return r.commitDiff(hash, file)
}

// ChangeDiff reads an uncommitted change to a file, as Status listed it: the staged one, from
// the last commit to the index, or else the one not staged yet, from the index to the
// working tree. root is the repository root.
func (s *Service) ChangeDiff(connID, root string, file FileStatus, staged bool) (FileDiff, error) {
	r, err := s.repo(connID, root)
	if err != nil {
		return FileDiff{}, err
	}
	if file.Path == "" || strings.HasPrefix(file.Path, "/") || slices.Contains(strings.Split(file.Path, "/"), "..") {
		return FileDiff{}, fmt.Errorf("invalid path %q", file.Path)
	}
	var d FileDiff
	if staged {
		if file.Index != "A" {
			if _, err := r.query("rev-parse", "--quiet", "--verify", "HEAD"); err == nil {
				before := file.Path
				if file.OrigPath != "" {
					before = file.OrigPath
				}
				if d.Original, err = r.blob("HEAD", before, &d); err != nil {
					return FileDiff{}, err
				}
			}
		}
		if file.Index != "D" {
			if d.Modified, err = r.blob("", file.Path, &d); err != nil {
				return FileDiff{}, err
			}
		}
	} else {
		if file.Worktree != "?" {
			if d.Original, err = r.blob("", file.Path, &d); err != nil {
				return FileDiff{}, err
			}
		}
		if file.Worktree != "D" {
			fc, err := s.fs.ReadFile(connID, strings.TrimSuffix(root, "/")+"/"+file.Path)
			if err != nil {
				return FileDiff{}, err
			}
			d.Modified = fc.Content
			d.Binary = d.Binary || fc.Binary
			d.TooLarge = d.TooLarge || fc.TooLarge || fc.Size > maxDiffSize
		}
	}
	if d.Binary || d.TooLarge {
		d.Original, d.Modified = "", ""
	}
	return d, nil
}

// DeleteBranch deletes a local branch that is not checked out. Unless force is set, a branch
// with commits that are on no other branch is kept, and NotMerged reported.
func (s *Service) DeleteBranch(connID, root, name string, force bool) (DeletedBranch, error) {
	r, err := s.repo(connID, root)
	if err != nil {
		return DeletedBranch{}, err
	}
	return r.deleteBranch(name, force)
}

// DeleteRemoteBranch deletes a branch from its remote.
func (s *Service) DeleteRemoteBranch(connID, root string, branch RemoteBranch) error {
	r, err := s.repo(connID, root)
	if err != nil {
		return err
	}
	return r.deleteRemoteBranch(branch)
}

// DeleteTag deletes a tag from this repository, and reports the remotes that still have it.
func (s *Service) DeleteTag(connID, root, name string) (DeletedTag, error) {
	r, err := s.repo(connID, root)
	if err != nil {
		return DeletedTag{}, err
	}
	return r.deleteTag(name)
}

// DeleteRemoteTag deletes a tag from a remote.
func (s *Service) DeleteRemoteTag(connID, root, remote, name string) error {
	r, err := s.repo(connID, root)
	if err != nil {
		return err
	}
	return r.deleteRemoteTag(remote, name)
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
	if st.Branch == "" && st.Commit != "" && st.Operation == "" {
		// Fails if no tag points at HEAD.
		if out, err := r.query("describe", "--tags", "--exact-match", "HEAD"); err == nil {
			st.Tag = strings.TrimSpace(out)
		}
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

func (r repo) fastForward() error {
	// Putting stashed changes back could end in a conflict. Set this way rather than with
	// --no-autostash, which older versions of git don't know.
	return r.action("", "-c", "merge.autoStash=false", "merge", "--ff-only", "--quiet", "@{upstream}")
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
	var defaults []string
	local, remote := []Branch{}, []Branch{}
	for line := range strings.Lines(out) {
		ref, symref, _ := strings.Cut(strings.TrimSuffix(line, "\n"), " ")
		if name, ok := strings.CutPrefix(ref, "refs/heads/"); ok {
			local = append(local, Branch{Name: name})
		} else if name, ok := strings.CutPrefix(ref, "refs/remotes/"); ok {
			if symref == "" {
				remote = append(remote, Branch{Name: name, Remote: true})
			} else if remoteName, ok := strings.CutSuffix(name, "/HEAD"); ok {
				// refs/remotes/origin/HEAD points at refs/remotes/origin/main.
				if target, ok := strings.CutPrefix(symref, "refs/remotes/"+remoteName+"/"); ok {
					defaults = append(defaults, target)
				}
			}
		}
	}
	if len(defaults) == 0 {
		defaults = []string{"main", "master"}
	}
	for i := range local {
		local[i].Default = slices.Contains(defaults, local[i].Name)
	}
	remote = slices.DeleteFunc(remote, func(b Branch) bool {
		_, short, _ := strings.Cut(b.Name, "/")
		return slices.ContainsFunc(local, func(l Branch) bool { return l.Name == short })
	})
	return append(local, remote...), nil
}

// tags lists the tags, newest first.
func (r repo) tags() ([]Branch, error) {
	out, err := r.query("for-each-ref", "--sort=-creatordate", "--format=%(refname)", "refs/tags")
	if err != nil {
		return nil, err
	}
	tags := []Branch{}
	for line := range strings.Lines(out) {
		if name, ok := strings.CutPrefix(strings.TrimSuffix(line, "\n"), "refs/tags/"); ok {
			tags = append(tags, Branch{Name: name, Tag: true})
		}
	}
	return tags, nil
}

func (r repo) switchTo(b Branch) error {
	if strings.HasPrefix(b.Name, "-") {
		return fmt.Errorf("invalid branch name %q", b.Name)
	}
	if b.Tag {
		// The full ref, in case a branch has the same name.
		return r.action("", "checkout", "--detach", "refs/tags/"+b.Name, "--")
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

func (r repo) deleteBranch(name string, force bool) (DeletedBranch, error) {
	if name == "" || strings.HasPrefix(name, "-") {
		return DeletedBranch{}, fmt.Errorf("invalid branch name %q", name)
	}
	branches, err := r.branches()
	if err != nil {
		return DeletedBranch{}, err
	}
	if slices.Contains(branches, Branch{Name: name, Default: true}) {
		return DeletedBranch{}, fmt.Errorf("%s is the default branch", name)
	}
	// Looked up first: deleting the branch also deletes its settings.
	remote := r.remoteBranchOf(name)

	flag := "-d"
	if force {
		flag = "-D"
	}
	ctx, cancel := context.WithTimeout(context.Background(), queryTimeout)
	defer cancel()
	// In English, to recognise the message.
	_, err = r.run(ctx, []string{noPrompt, "LC_ALL=C"}, "", "-C", r.dir, "branch", flag, name)
	var ge *gitError
	if !force && errors.As(err, &ge) && strings.Contains(ge.output, "not fully merged") {
		return DeletedBranch{NotMerged: true}, nil
	}
	if err != nil {
		return DeletedBranch{}, err
	}
	if remote != nil && !r.remoteHas(*remote) {
		remote = nil
	}
	return DeletedBranch{Remote: remote}, nil
}

// remoteBranchOf returns the remote branch a local one tracks or, without that, the one of
// the same name it was probably pushed to or came from. Nil if there is none.
func (r repo) remoteBranchOf(name string) *RemoteBranch {
	remote, _ := r.query("config", "branch."+name+".remote")
	merge, _ := r.query("config", "branch."+name+".merge")
	remote, merge = strings.TrimSpace(remote), strings.TrimSpace(merge)
	if remote != "" && remote != "." {
		if short, ok := strings.CutPrefix(merge, "refs/heads/"); ok {
			return &RemoteBranch{Remote: remote, Name: short}
		}
	}
	out, err := r.query("remote")
	if err != nil {
		return nil
	}
	remotes := strings.Fields(out)
	// origin first
	slices.SortStableFunc(remotes, func(a, b string) int {
		return boolInt(b == "origin") - boolInt(a == "origin")
	})
	for _, remote := range remotes {
		if r.hasTrackingRef(RemoteBranch{remote, name}) {
			return &RemoteBranch{Remote: remote, Name: name}
		}
	}
	return nil
}

// remoteHas asks the remote whether it still has a branch. If it can't be asked, e.g.
// offline, the answer is what the last fetch found.
func (r repo) remoteHas(b RemoteBranch) bool {
	_, err := r.query("ls-remote", "--exit-code", "--heads", b.Remote, "refs/heads/"+b.Name)
	var ge *gitError
	switch {
	case err == nil:
		return true
	case errors.As(err, &ge) && ge.code == 2: // nothing matched
		return false
	}
	return r.hasTrackingRef(b)
}

func (r repo) hasTrackingRef(b RemoteBranch) bool {
	_, err := r.query("rev-parse", "--quiet", "--verify", "refs/remotes/"+b.Remote+"/"+b.Name)
	return err == nil
}

func (r repo) deleteRemoteBranch(b RemoteBranch) error {
	if b.Remote == "" || b.Name == "" || strings.HasPrefix(b.Remote, "-") || strings.HasPrefix(b.Name, "-") {
		return fmt.Errorf("invalid remote branch %s/%s", b.Remote, b.Name)
	}
	return r.action("", "push", b.Remote, "--delete", "refs/heads/"+b.Name)
}

func (r repo) deleteTag(name string) (DeletedTag, error) {
	if name == "" || strings.HasPrefix(name, "-") {
		return DeletedTag{}, fmt.Errorf("invalid tag name %q", name)
	}
	if err := r.action("", "tag", "-d", name); err != nil {
		return DeletedTag{}, err
	}
	out, err := r.query("remote")
	if err != nil {
		return DeletedTag{}, err
	}
	remotes := []string{}
	for remote := range strings.FieldsSeq(out) {
		// Remotes that can't be asked, e.g. offline, are left out.
		if _, err := r.query("ls-remote", "--exit-code", "--tags", remote, "refs/tags/"+name); err == nil {
			remotes = append(remotes, remote)
		}
	}
	return DeletedTag{Remotes: remotes}, nil
}

func (r repo) deleteRemoteTag(remote, name string) error {
	if remote == "" || name == "" || strings.HasPrefix(remote, "-") || strings.HasPrefix(name, "-") {
		return fmt.Errorf("invalid remote tag %s %s", remote, name)
	}
	return r.action("", "push", remote, "--delete", "refs/tags/"+name)
}

func boolInt(b bool) int {
	if b {
		return 1
	}
	return 0
}

// logFormat has logFields fields. With -z, fields and commits are all separated by NUL, the
// one character a commit message can't contain.
const (
	logFormat = "%H%x00%h%x00%an%x00%ae%x00%at%x00%D%x00%s%x00%b"
	logFields = 8
)

func (r repo) log(limit int) ([]Commit, error) {
	if limit <= 0 {
		return nil, fmt.Errorf("invalid limit %d", limit)
	}
	// Before the first commit there is no history, and git log fails.
	if _, err := r.query("rev-parse", "--quiet", "--verify", "HEAD"); err != nil {
		return []Commit{}, nil
	}
	out, err := r.query("log", "-z", "--format="+logFormat, "--decorate=short", "-n", strconv.Itoa(limit), "HEAD", "--")
	if err != nil {
		return nil, err
	}
	return parseLog(out)
}

func parseLog(out string) ([]Commit, error) {
	commits := []Commit{}
	out = strings.TrimSuffix(out, "\x00")
	if out == "" {
		return commits, nil
	}
	f := strings.Split(out, "\x00")
	if len(f)%logFields != 0 {
		return nil, fmt.Errorf("unexpected git log output: %q", out[:min(len(out), 200)])
	}
	for ; len(f) > 0; f = f[logFields:] {
		t, _ := strconv.ParseInt(f[4], 10, 64)
		refs := []string{}
		if f[5] != "" {
			refs = strings.Split(f[5], ", ")
		}
		commits = append(commits, Commit{
			Hash: f[0], ShortHash: f[1], Author: f[2], Email: f[3], Time: t,
			Refs: refs, Subject: f[6], Body: strings.TrimSpace(f[7]),
		})
	}
	return commits, nil
}

func (r repo) commitFiles(hash string) ([]CommitFile, error) {
	if !isHash(hash) {
		return nil, fmt.Errorf("invalid commit %q", hash)
	}
	out, err := r.query("rev-list", "--parents", "-n", "1", hash, "--")
	if err != nil {
		return nil, err
	}
	// The commit, then its parents. The first commit is compared with nothing.
	trees := []string{"--root", hash}
	if f := strings.Fields(out); len(f) > 1 {
		trees = []string{f[1], hash}
	}
	diff := func(format string) (string, error) {
		return r.query(append([]string{"diff-tree", "-r", "-z", "-M", "--no-commit-id", format}, trees...)...)
	}
	names, err := diff("--name-status")
	if err != nil {
		return nil, err
	}
	files, err := parseNameStatus(names)
	if err != nil {
		return nil, err
	}
	counts, err := diff("--numstat")
	if err != nil {
		return nil, err
	}
	addCounts(files, counts)
	return files, nil
}

func isHash(s string) bool {
	if len(s) < 4 || len(s) > 64 {
		return false
	}
	for _, c := range s {
		if !strings.ContainsRune("0123456789abcdef", c) {
			return false
		}
	}
	return true
}

// parseNameStatus reads `git diff-tree --name-status -z`: "M\0path\0", or "R100\0old\0new\0".
func parseNameStatus(out string) ([]CommitFile, error) {
	files := []CommitFile{}
	f := strings.Split(strings.TrimSuffix(out, "\x00"), "\x00")
	for i := 0; i < len(f) && f[i] != ""; {
		status := f[i][:1]
		n := 1
		if status == "R" || status == "C" {
			n = 2
		}
		if i+n >= len(f) {
			return nil, fmt.Errorf("unexpected git diff-tree output: %q", out[:min(len(out), 200)])
		}
		file := CommitFile{Status: status, Path: f[i+n]}
		if n == 2 {
			file.OrigPath = f[i+1]
		}
		files = append(files, file)
		i += n + 1
	}
	return files, nil
}

// addCounts reads `git diff-tree --numstat -z` into files, which list the same changes in
// the same order: "1\t2\tpath\0", or "1\t2\t\0old\0new\0" for a rename; "-" for binary.
func addCounts(files []CommitFile, out string) {
	f := strings.Split(strings.TrimSuffix(out, "\x00"), "\x00")
	for i, n := 0, 0; i < len(f) && n < len(files); n++ {
		parts := strings.SplitN(f[i], "\t", 3)
		if len(parts) != 3 {
			return
		}
		path := parts[2]
		i++
		if path == "" && i+1 < len(f) { // renamed: the old path, then the new one
			path = f[i+1]
			i += 2
		}
		if path != files[n].Path {
			return
		}
		files[n].Added, files[n].Deleted = count(parts[0]), count(parts[1])
	}
}

func count(s string) int {
	n, err := strconv.Atoi(s)
	if err != nil {
		return -1
	}
	return n
}

func (r repo) commitDiff(hash string, file CommitFile) (FileDiff, error) {
	if !isHash(hash) {
		return FileDiff{}, fmt.Errorf("invalid commit %q", hash)
	}
	if file.Path == "" {
		return FileDiff{}, errors.New("no file given")
	}
	var d FileDiff
	if file.Status != "D" {
		text, err := r.blob(hash, file.Path, &d)
		if err != nil {
			return FileDiff{}, err
		}
		d.Modified = text
	}
	if file.Status != "A" {
		out, err := r.query("rev-list", "--parents", "-n", "1", hash, "--")
		if err != nil {
			return FileDiff{}, err
		}
		if f := strings.Fields(out); len(f) > 1 {
			before := file.Path
			if file.OrigPath != "" {
				before = file.OrigPath
			}
			text, err := r.blob(f[1], before, &d)
			if err != nil {
				return FileDiff{}, err
			}
			d.Original = text
		}
	}
	if d.Binary || d.TooLarge {
		d.Original, d.Modified = "", ""
	}
	return d, nil
}

// blob reads a file as it is in a commit, or in the index if rev is empty, and notes in d if
// it can't be shown as text.
func (r repo) blob(rev, path string, d *FileDiff) (string, error) {
	object := rev + ":" + path
	size, err := r.query("cat-file", "-s", object)
	if err != nil {
		return "", err
	}
	if n, _ := strconv.Atoi(strings.TrimSpace(size)); n > maxDiffSize {
		d.TooLarge = true
		return "", nil
	}
	text, err := r.query("cat-file", "blob", object)
	if err != nil {
		return "", err
	}
	// As git decides: a NUL near the start means binary.
	if strings.Contains(text[:min(len(text), 8000)], "\x00") {
		d.Binary = true
		return "", nil
	}
	return text, nil
}
