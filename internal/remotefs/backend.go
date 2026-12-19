package remotefs

import (
	"io"
	"os"
	"path/filepath"
	"strings"

	"github.com/pkg/sftp"
	"golang.org/x/sys/unix"
)

// backend is the set of filesystem primitives the service needs. Method semantics follow
// *sftp.Client; paths are always absolute and slash-separated.
type backend interface {
	Getwd() (string, error)
	RealPath(p string) (string, error)
	Stat(p string) (os.FileInfo, error)
	Lstat(p string) (os.FileInfo, error)
	ReadDir(p string) ([]os.FileInfo, error)
	OpenFile(p string, flags int) (io.ReadWriteCloser, error)
	MkdirAll(p string) error
	Chmod(p string, mode os.FileMode) error
	Remove(p string) error
	RemoveAll(p string) error
	Rename(from, to string) error
	// PosixRename moves from over to, replacing it if it exists.
	PosixRename(from, to string) error
	// Symlink makes p a symbolic link to target.
	Symlink(target, p string) error
}

// sftpBackend is a remote host's filesystem.
type sftpBackend struct{ *sftp.Client }

func (b sftpBackend) OpenFile(p string, flags int) (io.ReadWriteCloser, error) {
	f, err := b.Client.OpenFile(p, flags)
	if err != nil {
		return nil, err
	}
	return f, nil
}

// localBackend is this Mac's filesystem.
type localBackend struct{}

func (localBackend) Getwd() (string, error)                 { return os.UserHomeDir() }
func (localBackend) RealPath(p string) (string, error)      { return filepath.EvalSymlinks(p) }
func (localBackend) Stat(p string) (os.FileInfo, error)     { return os.Stat(p) }
func (localBackend) Lstat(p string) (os.FileInfo, error)    { return os.Lstat(p) }
func (localBackend) MkdirAll(p string) error                { return os.MkdirAll(p, 0o755) }
func (localBackend) Chmod(p string, mode os.FileMode) error { return os.Chmod(p, mode) }
func (localBackend) Remove(p string) error                  { return os.Remove(p) }
func (localBackend) RemoveAll(p string) error               { return os.RemoveAll(p) }
func (localBackend) Rename(from, to string) error           { return os.Rename(from, to) }
func (localBackend) Symlink(target, p string) error         { return os.Symlink(target, p) }

func (localBackend) ReadDir(p string) ([]os.FileInfo, error) {
	entries, err := os.ReadDir(p)
	if err != nil {
		return nil, err
	}
	infos := make([]os.FileInfo, 0, len(entries))
	for _, e := range entries {
		// An entry can disappear between listing and lstat; leave it out.
		if fi, err := e.Info(); err == nil {
			infos = append(infos, fi)
		}
	}
	return infos, nil
}

func (localBackend) OpenFile(p string, flags int) (io.ReadWriteCloser, error) {
	f, err := os.OpenFile(p, flags, 0o644)
	if err != nil {
		return nil, err
	}
	return f, nil
}

// PosixRename also carries over the replaced file's extended attributes, so that saving
// doesn't drop Finder tags and comments.
func (localBackend) PosixRename(from, to string) error {
	copyXattrs(to, from)
	return os.Rename(from, to)
}

// copyXattrs is best effort: some attributes are managed by the system and can't be set.
func copyXattrs(from, to string) {
	n, err := unix.Listxattr(from, nil)
	if err != nil || n == 0 {
		return
	}
	names := make([]byte, n)
	if n, err = unix.Listxattr(from, names); err != nil {
		return
	}
	for name := range strings.SplitSeq(strings.TrimSuffix(string(names[:n]), "\x00"), "\x00") {
		size, err := unix.Getxattr(from, name, nil)
		if err != nil {
			continue
		}
		value := make([]byte, size)
		if size, err = unix.Getxattr(from, name, value); err != nil {
			continue
		}
		_ = unix.Setxattr(to, name, value[:size], 0)
	}
}
