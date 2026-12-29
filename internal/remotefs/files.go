package remotefs

import (
	"errors"
	"io"
	"io/fs"
	"os"
	"path"

	"github.com/vaclovas2020/matrix/internal/sshconn"
)

// What other packages do with files on the machine of a connection. These are functions
// rather than methods of Service, which the frontend could call.

// WriteExecutable puts a program at p, in a folder that is made if it's missing. One that is
// there already is replaced as a whole, so copies of it that run aren't disturbed.
func WriteExecutable(reg *sshconn.Registry, connID, p string, data []byte) error {
	c, err := NewService(reg).client(connID)
	if err != nil {
		return err
	}
	if err := c.MkdirAll(path.Dir(p)); err != nil {
		return err
	}
	_, err = c.Lstat(p)
	return atomicWrite(c, p, data, 0o755, err == nil)
}

// ReadHomeFile reads a file whose path is relative to the user's home folder, up to limit
// bytes. It is read only if want agrees, given its size, or -1 when it doesn't exist.
func ReadHomeFile(reg *sshconn.Registry, connID, rel string, limit int64, want func(size int64) bool) ([]byte, error) {
	c, err := NewService(reg).client(connID)
	if err != nil {
		return nil, err
	}
	home, err := c.Getwd()
	if err != nil {
		return nil, err
	}
	p := path.Join(home, rel)
	st, err := c.Stat(p)
	if errors.Is(err, fs.ErrNotExist) {
		want(-1)
		return nil, nil
	}
	if err != nil {
		return nil, err
	}
	if !want(st.Size()) {
		return nil, nil
	}
	f, err := c.OpenFile(p, os.O_RDONLY)
	if err != nil {
		return nil, err
	}
	defer f.Close()
	return io.ReadAll(io.LimitReader(f, limit))
}
