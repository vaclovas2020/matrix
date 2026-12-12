package remotefs

import (
	"bytes"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"io/fs"
	"os"
	"path"
	"regexp"
	"sort"
	"strings"
)

// ClaudeSession is a Claude Code conversation recorded for a folder, which `claude --resume`
// can continue.
type ClaudeSession struct {
	ID    string `json:"id"`
	Title string `json:"title"`
	Mtime int64  `json:"mtime"` // unix seconds of the last change
}

const (
	// maxClaudeSessions is how many of the most recent sessions are listed.
	maxClaudeSessions = 50
	// claudeChunk is how much is read from each end of a session file; they grow to megabytes.
	claudeChunk = 64 << 10
	// maxTitleRunes is where a long title (a whole first prompt, say) is cut off.
	maxTitleRunes = 200
)

var (
	// sessionName matches a session file. Only such ids are listed, so they are safe to put
	// in a shell command.
	sessionName = regexp.MustCompile(`^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}\.jsonl$`)
	notAlnum    = regexp.MustCompile(`[^A-Za-z0-9]`)
)

// ClaudeSessions lists the Claude Code sessions that ran in root, newest first. They are the
// ones on the machine of the connection, under ~/.claude/projects.
func (s *Service) ClaudeSessions(connID, root string) ([]ClaudeSession, error) {
	c, err := s.client(connID)
	if err != nil {
		return nil, err
	}
	return claudeSessions(c, root, maxClaudeSessions)
}

// DeleteClaudeSession removes a Claude Code session of root, and what Claude Code keeps
// alongside it.
func (s *Service) DeleteClaudeSession(connID, root, id string) error {
	c, err := s.client(connID)
	if err != nil {
		return err
	}
	return deleteClaudeSession(c, root, id)
}

// DeleteClaudeSessions removes every Claude Code session that ClaudeSessions would list for
// root, not only the most recent ones. It returns how many it removed.
func (s *Service) DeleteClaudeSessions(connID, root string) (int, error) {
	c, err := s.client(connID)
	if err != nil {
		return 0, err
	}
	return deleteClaudeSessions(c, root)
}

func deleteClaudeSessions(c backend, root string) (int, error) {
	sessions, err := claudeSessions(c, root, 0)
	if err != nil {
		return 0, err
	}
	n := 0
	var errs []error
	for _, cs := range sessions {
		if err := deleteClaudeSession(c, root, cs.ID); err != nil {
			errs = append(errs, err)
			continue
		}
		n++
	}
	return n, errors.Join(errs...)
}

// claudeProjectDir is the name Claude Code gives the folder that keeps root's sessions.
func claudeProjectDir(root string) string {
	return notAlnum.ReplaceAllString(root, "-")
}

// claudeDir is ~/.claude on the machine of c.
func claudeDir(c backend) (string, error) {
	home, err := c.Getwd()
	if err != nil {
		return "", err
	}
	return path.Join(home, ".claude"), nil
}

// claudeSessions lists root's sessions, newest first; at most limit of them, unless it is 0.
func claudeSessions(c backend, root string, limit int) ([]ClaudeSession, error) {
	base, err := claudeDir(c)
	if err != nil {
		return nil, err
	}
	dir := path.Join(base, "projects", claudeProjectDir(root))
	infos, err := c.ReadDir(dir)
	if errors.Is(err, fs.ErrNotExist) {
		return []ClaudeSession{}, nil
	}
	if err != nil {
		return nil, err
	}
	files := make([]os.FileInfo, 0, len(infos))
	for _, fi := range infos {
		if fi.Mode().IsRegular() && sessionName.MatchString(fi.Name()) {
			files = append(files, fi)
		}
	}
	sort.SliceStable(files, func(i, j int) bool { return files[i].ModTime().After(files[j].ModTime()) })
	if limit > 0 && len(files) > limit {
		files = files[:limit]
	}
	out := []ClaudeSession{}
	for _, fi := range files {
		title, cwd, err := readClaudeSession(c, path.Join(dir, fi.Name()), fi.Size())
		// Another folder whose name maps to the same directory, or a session with nothing in it.
		if err != nil || title == "" || (cwd != "" && cwd != root) {
			continue
		}
		out = append(out, ClaudeSession{
			ID:    strings.TrimSuffix(fi.Name(), ".jsonl"),
			Title: truncateRunes(title, maxTitleRunes),
			Mtime: fi.ModTime().Unix(),
		})
	}
	return out, nil
}

// deleteClaudeSession removes a session's file. What Claude Code keeps alongside it (the
// session's subagents, file backups and environment) goes too, as far as it can.
func deleteClaudeSession(c backend, root, id string) error {
	if !sessionName.MatchString(id + ".jsonl") {
		return fmt.Errorf("%q is not a Claude session id", id)
	}
	base, err := claudeDir(c)
	if err != nil {
		return err
	}
	project := path.Join(base, "projects", claudeProjectDir(root))
	if err := c.Remove(path.Join(project, id+".jsonl")); err != nil && !errors.Is(err, fs.ErrNotExist) {
		return err
	}
	for _, dir := range []string{path.Join(project, id), path.Join(base, "file-history", id), path.Join(base, "session-env", id)} {
		if st, err := c.Lstat(dir); err == nil && st.IsDir() {
			_ = c.RemoveAll(dir)
		}
	}
	return nil
}

// sessionInfo is what a session file tells about the session, as far as it was read.
type sessionInfo struct {
	customTitle, aiTitle, lastPrompt, firstPrompt, cwd string
}

func (i sessionInfo) title() string {
	for _, t := range []string{i.customTitle, i.aiTitle, i.lastPrompt, i.firstPrompt} {
		if t = strings.Join(strings.Fields(t), " "); t != "" {
			return t
		}
	}
	return ""
}

// readClaudeSession finds a session's title and working directory. Titles are written again
// as the session goes on, so the end of the file has the latest one; the start is read only
// when the end doesn't have what is needed.
func readClaudeSession(c backend, p string, size int64) (title, cwd string, err error) {
	f, err := c.OpenFile(p, os.O_RDONLY)
	if err != nil {
		return "", "", err
	}
	defer f.Close()
	ra, ok := f.(io.ReaderAt)
	if !ok {
		return "", "", fmt.Errorf("%s: cannot read at an offset", p)
	}
	var info sessionInfo
	tailStart := max(size-claudeChunk, 0)
	if err := scanChunk(ra, tailStart, size, size, &info); err != nil {
		return "", "", err
	}
	if tailStart > 0 && (info.title() == "" || info.cwd == "") {
		var head sessionInfo
		if err := scanChunk(ra, 0, min(claudeChunk, tailStart), size, &head); err != nil {
			return "", "", err
		}
		info.firstPrompt = head.firstPrompt
		if info.cwd == "" {
			info.cwd = head.cwd
		}
	}
	return info.title(), info.cwd, nil
}

// scanChunk reads the bytes from start to end of a file of the given size and takes what it
// can from the whole lines among them.
func scanChunk(r io.ReaderAt, start, end, size int64, info *sessionInfo) error {
	buf := make([]byte, end-start)
	if n, err := r.ReadAt(buf, start); n < len(buf) {
		return err
	}
	lines := bytes.Split(buf, []byte{'\n'})
	// The chunk may begin or end in the middle of a line.
	if start > 0 {
		lines = lines[1:]
	}
	if end < size {
		lines = lines[:len(lines)-1]
	}
	for _, l := range lines {
		scanLine(l, info)
	}
	return nil
}

type sessionLine struct {
	Type        string `json:"type"`
	CustomTitle string `json:"customTitle"`
	AITitle     string `json:"aiTitle"`
	LastPrompt  string `json:"lastPrompt"`
	Cwd         string `json:"cwd"`
	IsMeta      bool   `json:"isMeta"`
	IsSidechain bool   `json:"isSidechain"`
	Message     struct {
		Content json.RawMessage `json:"content"`
	} `json:"message"`
}

// scanLine takes the titles and working directory from one line of a session. Later lines
// replace what earlier ones gave, except for the first prompt.
func scanLine(b []byte, info *sessionInfo) {
	var l sessionLine
	if json.Unmarshal(b, &l) != nil {
		return
	}
	if l.Cwd != "" && !l.IsSidechain {
		info.cwd = l.Cwd
	}
	switch l.Type {
	case "custom-title":
		info.customTitle = l.CustomTitle
	case "ai-title":
		info.aiTitle = l.AITitle
	case "last-prompt":
		info.lastPrompt = l.LastPrompt
	case "user":
		if info.firstPrompt == "" && !l.IsMeta && !l.IsSidechain {
			info.firstPrompt = promptText(l.Message.Content)
		}
	}
}

// promptText is what the user typed in a message, or "" for tool results and the notes
// Claude Code adds itself (command output, reminders), which come wrapped in tags.
func promptText(content json.RawMessage) string {
	var text string
	if json.Unmarshal(content, &text) != nil {
		var blocks []struct {
			Type string `json:"type"`
			Text string `json:"text"`
		}
		if json.Unmarshal(content, &blocks) != nil {
			return ""
		}
		for _, b := range blocks {
			if b.Type == "text" {
				text = b.Text
				break
			}
		}
	}
	text = strings.TrimSpace(text)
	if strings.HasPrefix(text, "<") {
		return ""
	}
	return text
}

func truncateRunes(s string, n int) string {
	r := []rune(s)
	if len(r) <= n {
		return s
	}
	return strings.TrimSpace(string(r[:n-1])) + "…"
}
