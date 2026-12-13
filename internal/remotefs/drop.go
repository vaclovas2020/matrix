package remotefs

import (
	"fmt"
	"io"
	"os"
	"path"
	"path/filepath"
	"strings"

	"github.com/wailsapp/wails/v3/pkg/application"
)

// EventFilesDropped is sent to a window when files from Finder are dropped on one of its
// folders. It carries a Drop.
const EventFilesDropped = "files:dropped"

// DropTargetAttribute marks an element files can be dropped on. Its value is the folder
// they go to.
const DropTargetAttribute = "data-file-drop-target"

func init() {
	application.RegisterEvent[Drop](EventFilesDropped)
}

// Drop is files from this Mac dropped on a folder of the workspace.
type Drop struct {
	Files []string `json:"files"`
	Dir   string   `json:"dir"`
}

// Dropped turns what Wails reports about a drop into a Drop. It is false if the files
// weren't dropped on a folder.
func Dropped(files []string, target *application.DropTargetDetails) (Drop, bool) {
	if len(files) == 0 || target == nil || target.Attributes[DropTargetAttribute] == "" {
		return Drop{}, false
	}
	return Drop{Files: files, Dir: target.Attributes[DropTargetAttribute]}, true
}

// Import copies files and folders from this Mac into dir on the connection: uploads them
// to a remote host. A name dir already has is replaced if replace is set, else skipped.
// Returns how many of the sources were copied.
func (s *Service) Import(connID string, sources []string, dir string, replace bool) (int, error) {
	c, err := s.client(connID)
	if err != nil {
		return 0, err
	}
	return importAll(c, connID == LocalID, sources, dir, replace)
}

func importAll(c backend, local bool, sources []string, dir string, replace bool) (int, error) {
	copied := 0
	for _, src := range sources {
		src = filepath.Clean(src)
		dest := path.Join(dir, filepath.Base(src))
		if local {
			// Already there: copying a file onto itself would empty it.
			if src == dest {
				continue
			}
			if dir == src || strings.HasPrefix(dir, src+"/") {
				return copied, fmt.Errorf("can't copy %s into itself", filepath.Base(src))
			}
		}
		if _, err := c.Lstat(dest); err == nil {
			if !replace {
				continue
			}
			if err := c.RemoveAll(dest); err != nil {
				return copied, err
			}
		}
		if err := importPath(c, src, dest); err != nil {
			return copied, err
		}
		copied++
	}
	return copied, nil
}

// importPath copies src to dest, with what is inside a folder. Links are copied as links.
// Other special files, such as sockets, are left out.
func importPath(c backend, src, dest string) error {
	fi, err := os.Lstat(src)
	if err != nil {
		return err
	}
	switch {
	case fi.Mode()&os.ModeSymlink != 0:
		target, err := os.Readlink(src)
		if err != nil {
			return err
		}
		return c.Symlink(target, dest)
	case fi.IsDir():
		if err := c.MkdirAll(dest); err != nil {
			return err
		}
		entries, err := os.ReadDir(src)
		if err != nil {
			return err
		}
		for _, e := range entries {
			if err := importPath(c, filepath.Join(src, e.Name()), path.Join(dest, e.Name())); err != nil {
				return err
			}
		}
		// Last, as a folder that can't be written to can't take what is inside it.
		return c.Chmod(dest, fi.Mode().Perm())
	case fi.Mode().IsRegular():
		return importFile(c, src, dest, fi.Mode().Perm())
	}
	return nil
}

func importFile(c backend, src, dest string, perm os.FileMode) error {
	in, err := os.Open(src)
	if err != nil {
		return err
	}
	defer in.Close()
	out, err := c.OpenFile(dest, os.O_WRONLY|os.O_CREATE|os.O_TRUNC)
	if err != nil {
		return err
	}
	if _, err := io.Copy(out, in); err != nil {
		out.Close()
		return err
	}
	if err := out.Close(); err != nil {
		return err
	}
	return c.Chmod(dest, perm)
}
