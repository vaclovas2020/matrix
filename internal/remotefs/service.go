// Package remotefs exposes file operations on a remote host over SFTP, or on this Mac when
// the connection ID is LocalID.
package remotefs

import (
	"bytes"
	"crypto/rand"
	"encoding/hex"
	"errors"
	"fmt"
	"io"
	"os"
	"path"
	"sort"
	"strings"
	"unicode/utf8"

	"github.com/vaclovas2020/matrix/internal/sshconn"
)

// MaxEditableSize is the largest file the editor will open.
const MaxEditableSize = 10 << 20

// Entry is a directory listing item.
type Entry struct {
	Name      string `json:"name"`
	Path      string `json:"path"`
	IsDir     bool   `json:"isDir"`
	IsSymlink bool   `json:"isSymlink"`
	Size      int64  `json:"size"`
	Mtime     int64  `json:"mtime"` // unix seconds
	Mode      uint32 `json:"mode"`
}

// FileContent is the result of ReadFile.
type FileContent struct {
	Path     string `json:"path"`
	Content  string `json:"content"`
	Mtime    int64  `json:"mtime"`
	Size     int64  `json:"size"`
	Binary   bool   `json:"binary"`
	TooLarge bool   `json:"tooLarge"`
	// Image is set, and the content left out, for an image the app shows: pages load it
	// from ImagePath.
	Image bool `json:"image"`
}

// WriteResult is the result of WriteFile. Conflict is set (and nothing written)
// when the file changed on disk since it was opened.
type WriteResult struct {
	Mtime    int64 `json:"mtime"`
	Conflict bool  `json:"conflict"`
}

// Service is the Wails-bound filesystem service.
type Service struct {
	reg *sshconn.Registry
}

// NewService creates the filesystem service.
func NewService(reg *sshconn.Registry) *Service { return &Service{reg: reg} }

func (s *Service) client(connID string) (backend, error) {
	if connID == LocalID {
		return localBackend{}, nil
	}
	c, err := s.reg.Get(connID)
	if err != nil {
		return nil, err
	}
	return sftpBackend{c.SFTP}, nil
}

// Home returns the user's home (initial working) directory.
func (s *Service) Home(connID string) (string, error) {
	c, err := s.client(connID)
	if err != nil {
		return "", err
	}
	return c.Getwd()
}

// ResolveDir expands "~", makes the path absolute and verifies it is a directory.
func (s *Service) ResolveDir(connID, p string) (string, error) {
	c, err := s.client(connID)
	if err != nil {
		return "", err
	}
	return resolveDir(c, p)
}

// ListDir lists a directory: directories first, then files, case-insensitive by name.
// Git's own data (.git) is left out.
func (s *Service) ListDir(connID, dir string) ([]Entry, error) {
	c, err := s.client(connID)
	if err != nil {
		return nil, err
	}
	return listDir(c, dir)
}

// ReadFile reads a text file for editing.
func (s *Service) ReadFile(connID, p string) (FileContent, error) {
	c, err := s.client(connID)
	if err != nil {
		return FileContent{}, err
	}
	return readFile(c, p)
}

// WriteFile saves content. If expectedMtime is non-zero and the file's mtime differs,
// nothing is written and Conflict is returned (pass 0 to overwrite unconditionally).
func (s *Service) WriteFile(connID, p, content string, expectedMtime int64) (WriteResult, error) {
	c, err := s.client(connID)
	if err != nil {
		return WriteResult{}, err
	}
	return writeFile(c, p, []byte(content), expectedMtime)
}

// CreateFile creates an empty file; fails if it exists.
func (s *Service) CreateFile(connID, p string) error {
	c, err := s.client(connID)
	if err != nil {
		return err
	}
	f, err := c.OpenFile(p, os.O_CREATE|os.O_EXCL|os.O_WRONLY)
	if err != nil {
		return err
	}
	return f.Close()
}

// Mkdir creates a directory (and parents).
func (s *Service) Mkdir(connID, p string) error {
	c, err := s.client(connID)
	if err != nil {
		return err
	}
	return c.MkdirAll(p)
}

// Rename moves a file or directory; fails if the target exists.
func (s *Service) Rename(connID, from, to string) error {
	c, err := s.client(connID)
	if err != nil {
		return err
	}
	return rename(c, from, to)
}

// Delete removes a file, or a directory recursively.
func (s *Service) Delete(connID, p string) error {
	c, err := s.client(connID)
	if err != nil {
		return err
	}
	clean := path.Clean(p)
	if clean == "/" || clean == "." {
		return errors.New("refusing to delete root")
	}
	return c.RemoveAll(clean)
}

// --- implementation (takes a backend so it can be tested without SSH) ---

func resolveDir(c backend, p string) (string, error) {
	p = strings.TrimSpace(p)
	if p == "" || p == "~" || strings.HasPrefix(p, "~/") {
		home, err := c.Getwd()
		if err != nil {
			return "", err
		}
		if len(p) > 1 {
			p = path.Join(home, p[2:])
		} else {
			p = home
		}
	}
	if !path.IsAbs(p) {
		home, err := c.Getwd()
		if err != nil {
			return "", err
		}
		p = path.Join(home, p)
	}
	p = path.Clean(p)
	if real, err := c.RealPath(p); err == nil && real != "" {
		p = real
	}
	st, err := c.Stat(p)
	if err != nil {
		return "", err
	}
	if !st.IsDir() {
		return "", fmt.Errorf("%s is not a directory", p)
	}
	return p, nil
}

func rename(c backend, from, to string) error {
	if dst, err := c.Lstat(to); err == nil {
		// On a case-insensitive disk "Readme" also matches "README"; changing only the
		// case is still a valid rename.
		src, err := c.Lstat(from)
		if err != nil || !strings.EqualFold(from, to) || !os.SameFile(src, dst) {
			return fmt.Errorf("%s already exists", to)
		}
	}
	return c.Rename(from, to)
}

func listDir(c backend, dir string) ([]Entry, error) {
	infos, err := c.ReadDir(dir)
	if err != nil {
		return nil, err
	}
	out := make([]Entry, 0, len(infos))
	for _, fi := range infos {
		if fi.Name() == ".git" {
			continue
		}
		e := Entry{
			Name:  fi.Name(),
			Path:  path.Join(dir, fi.Name()),
			IsDir: fi.IsDir(),
			Size:  fi.Size(),
			Mtime: fi.ModTime().Unix(),
			Mode:  uint32(fi.Mode().Perm()),
		}
		if fi.Mode()&os.ModeSymlink != 0 {
			e.IsSymlink = true
			if target, err := c.Stat(e.Path); err == nil {
				e.IsDir = target.IsDir()
				e.Size = target.Size()
			}
		}
		out = append(out, e)
	}
	sort.Slice(out, func(i, j int) bool {
		if out[i].IsDir != out[j].IsDir {
			return out[i].IsDir
		}
		return strings.ToLower(out[i].Name) < strings.ToLower(out[j].Name)
	})
	return out, nil
}

func readFile(c backend, p string) (FileContent, error) {
	st, err := c.Stat(p)
	if err != nil {
		return FileContent{}, err
	}
	if st.IsDir() {
		return FileContent{}, fmt.Errorf("%s is a directory", p)
	}
	if !st.Mode().IsRegular() {
		// Opening a FIFO or device could block forever.
		return FileContent{}, fmt.Errorf("%s is not a regular file", p)
	}
	res := FileContent{Path: p, Mtime: st.ModTime().Unix(), Size: st.Size()}
	if imageType(p) != "" {
		res.Image = true
		return res, nil
	}
	if st.Size() > MaxEditableSize {
		res.TooLarge = true
		return res, nil
	}
	f, err := c.OpenFile(p, os.O_RDONLY)
	if err != nil {
		return FileContent{}, err
	}
	defer f.Close()
	data, err := io.ReadAll(io.LimitReader(f, MaxEditableSize+1))
	if err != nil {
		return FileContent{}, err
	}
	if len(data) > MaxEditableSize {
		res.TooLarge = true
		return res, nil
	}
	if isBinary(data) {
		res.Binary = true
		return res, nil
	}
	res.Content = string(data)
	return res, nil
}

func isBinary(data []byte) bool {
	head := data
	if len(head) > 8192 {
		head = head[:8192]
	}
	if bytes.IndexByte(head, 0) >= 0 {
		return true
	}
	return !utf8.Valid(data)
}

func writeFile(c backend, p string, data []byte, expectedMtime int64) (WriteResult, error) {
	st, statErr := c.Stat(p)
	exists := statErr == nil
	if exists && st.IsDir() {
		return WriteResult{}, fmt.Errorf("%s is a directory", p)
	}
	if exists && expectedMtime != 0 && st.ModTime().Unix() != expectedMtime {
		return WriteResult{Conflict: true, Mtime: st.ModTime().Unix()}, nil
	}

	// Atomic save: write a temp file next to the target, then rename over it.
	// Falls back to an in-place write when that's impossible (e.g. directory not
	// writable, or the target is a symlink whose link we must preserve).
	isLink := false
	if lst, err := c.Lstat(p); err == nil && lst.Mode()&os.ModeSymlink != 0 {
		isLink = true
	}
	if !isLink {
		// A new file is readable by all, and one that is replaced keeps its mode.
		mode := os.FileMode(0o644)
		if exists {
			mode = st.Mode().Perm()
		}
		if err := atomicWrite(c, p, data, mode, exists); err == nil {
			return statResult(c, p)
		}
	}
	f, err := c.OpenFile(p, os.O_WRONLY|os.O_CREATE|os.O_TRUNC)
	if err != nil {
		return WriteResult{}, err
	}
	if _, err := f.Write(data); err != nil {
		f.Close()
		return WriteResult{}, err
	}
	if err := f.Close(); err != nil {
		return WriteResult{}, err
	}
	return statResult(c, p)
}

// atomicWrite writes a file with the given mode, taking the place of the one at p if there is
// one (exists).
func atomicWrite(c backend, p string, data []byte, mode os.FileMode, exists bool) error {
	b := make([]byte, 4)
	_, _ = rand.Read(b)
	tmp := path.Join(path.Dir(p), "."+path.Base(p)+".matrix-"+hex.EncodeToString(b))
	f, err := c.OpenFile(tmp, os.O_WRONLY|os.O_CREATE|os.O_EXCL)
	if err != nil {
		return err
	}
	cleanup := func(e error) error {
		f.Close()
		_ = c.Remove(tmp)
		return e
	}
	// Set the mode before writing, so a private file's content is never readable by others.
	if err := c.Chmod(tmp, mode); err != nil {
		return cleanup(err)
	}
	if _, err := f.Write(data); err != nil {
		return cleanup(err)
	}
	if err := f.Close(); err != nil {
		_ = c.Remove(tmp)
		return err
	}
	if err := c.PosixRename(tmp, p); err != nil {
		// Server without posix-rename: plain rename only works when the target is absent.
		if exists {
			_ = c.Remove(tmp)
			return err
		}
		if err := c.Rename(tmp, p); err != nil {
			_ = c.Remove(tmp)
			return err
		}
	}
	return nil
}

func statResult(c backend, p string) (WriteResult, error) {
	st, err := c.Stat(p)
	if err != nil {
		return WriteResult{}, err
	}
	return WriteResult{Mtime: st.ModTime().Unix()}, nil
}
