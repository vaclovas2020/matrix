package plugins

import (
	"archive/zip"
	"errors"
	"fmt"
	"io"
	"io/fs"
	"os"
	"path"
	"path/filepath"
	"strings"
)

// Limits on what a plugin may unpack to.
const (
	maxFiles     = 2000
	maxTotalSize = 50 << 20
)

// errTooLarge is returned for a plugin over maxFiles or maxTotalSize.
var errTooLarge = fmt.Errorf("the plugin is too large: at most %d files and %d MB", maxFiles, maxTotalSize>>20)

// staged is a plugin copied into a temporary folder under the plugins folder, checked and
// ready to be moved into place.
type staged struct {
	tmp      string // the temporary folder, removed by discard
	root     string // the plugin's folder: tmp, or the single folder inside it
	manifest Manifest
}

func (st *staged) discard() { _ = os.RemoveAll(st.tmp) }

// budget counts what a plugin unpacks to, against the limits.
type budget struct {
	files int
	size  int64
}

func (b *budget) addFile() error {
	b.files++
	if b.files > maxFiles {
		return errTooLarge
	}
	return nil
}

// copyLimited copies r to a new file at dst, counting its bytes against the budget.
func (b *budget) copyLimited(dst string, r io.Reader, perm fs.FileMode) error {
	if err := os.MkdirAll(filepath.Dir(dst), 0o755); err != nil {
		return err
	}
	f, err := os.OpenFile(dst, os.O_WRONLY|os.O_CREATE|os.O_EXCL, perm)
	if err != nil {
		return err
	}
	left := maxTotalSize - b.size
	n, err := io.Copy(f, io.LimitReader(r, left+1))
	b.size += n
	if cerr := f.Close(); err == nil {
		err = cerr
	}
	if err == nil && b.size > maxTotalSize {
		err = errTooLarge
	}
	return err
}

// stage copies the plugin at src, a folder or a .zip of one, into a temporary folder and
// checks it.
func (s *Service) stage(src string) (*staged, error) {
	if s.dir == "" {
		return nil, errors.New("plugins can't be installed: there is no folder to keep them in")
	}
	if err := os.MkdirAll(s.dir, 0o755); err != nil {
		return nil, err
	}
	info, err := os.Stat(src)
	if err != nil {
		return nil, err
	}
	tmp, err := os.MkdirTemp(s.dir, ".install-")
	if err != nil {
		return nil, err
	}
	st := &staged{tmp: tmp, root: tmp}
	switch {
	case info.IsDir():
		err = copyTree(src, tmp)
	case strings.EqualFold(filepath.Ext(src), ".zip"):
		err = unzip(src, tmp)
	default:
		err = errors.New("choose a plugin's folder or a .zip of one")
	}
	if err == nil {
		st.root, err = pluginRoot(tmp)
	}
	if err == nil {
		st.manifest, err = readManifest(st.root)
	}
	if err == nil {
		err = s.checkInstallable(st.manifest)
	}
	if err != nil {
		st.discard()
		return nil, err
	}
	return st, nil
}

// checkInstallable fails for a plugin that can't be installed next to the others.
func (s *Service) checkInstallable(m Manifest) error {
	if s.isBuiltin(m.ID) {
		return fmt.Errorf("%q is the id of a plugin built into Matrix", m.ID)
	}
	return checkSupported(m, s.version)
}

// commit moves a staged plugin into place, replacing the version installed before.
func (s *Service) commit(st *staged) error {
	defer st.discard()
	dst := filepath.Join(s.dir, st.manifest.ID)
	var old string
	if _, err := os.Lstat(dst); err == nil {
		// Kept beside the plugins until the new version is in place: not in st.tmp, which
		// may be the plugin's own folder.
		aside, err := os.MkdirTemp(s.dir, ".replace-")
		if err != nil {
			return err
		}
		defer os.RemoveAll(aside)
		old = filepath.Join(aside, st.manifest.ID)
		if err := os.Rename(dst, old); err != nil {
			return err
		}
	}
	if err := os.Rename(st.root, dst); err != nil {
		if old != "" {
			_ = os.Rename(old, dst)
		}
		return err
	}
	return nil
}

// pluginRoot is the folder in tmp with the manifest: tmp itself, or the one folder in it, as
// when a plugin's folder was zipped. Finder's leftovers don't count.
func pluginRoot(tmp string) (string, error) {
	if _, err := os.Lstat(filepath.Join(tmp, ManifestFile)); err == nil {
		return tmp, nil
	}
	entries, err := os.ReadDir(tmp)
	if err != nil {
		return "", err
	}
	var dirs []string
	for _, e := range entries {
		if ignored(e.Name()) {
			continue
		}
		if !e.IsDir() {
			return tmp, nil
		}
		dirs = append(dirs, e.Name())
	}
	if len(dirs) == 1 {
		return filepath.Join(tmp, dirs[0]), nil
	}
	return tmp, nil
}

// ignored reports whether a file at the top of a zip is macOS metadata, not the plugin's.
func ignored(name string) bool { return name == "__MACOSX" || name == ".DS_Store" }

// unzip unpacks the zip at src into dst. Entries that would land outside dst, links and
// anything over the limits fail it.
func unzip(src, dst string) error {
	zr, err := zip.OpenReader(src)
	if err != nil {
		return fmt.Errorf("not a zip file: %w", err)
	}
	defer zr.Close()
	var b budget
	for _, f := range zr.File {
		name, err := entryPath(f.Name)
		if err != nil {
			return err
		}
		if name == "" || ignored(strings.SplitN(name, "/", 2)[0]) {
			continue
		}
		target := filepath.Join(dst, filepath.FromSlash(name))
		mode := f.Mode()
		switch {
		case mode.IsDir():
			if err := os.MkdirAll(target, 0o755); err != nil {
				return err
			}
		case mode.IsRegular():
			if err := b.addFile(); err != nil {
				return err
			}
			if err := unzipFile(f, target, &b); err != nil {
				return err
			}
		default:
			return fmt.Errorf("%s: links and special files aren't allowed in a plugin", f.Name)
		}
	}
	return nil
}

func unzipFile(f *zip.File, target string, b *budget) error {
	r, err := f.Open()
	if err != nil {
		return err
	}
	defer r.Close()
	return b.copyLimited(target, r, filePerm(f.Mode()))
}

// entryPath is a zip entry's path, cleaned; "" for the zip's top. It fails for a path that
// leaves the folder the zip is unpacked into.
func entryPath(name string) (string, error) {
	if strings.Contains(name, `\`) || path.IsAbs(name) {
		return "", fmt.Errorf("%s: not a path inside the plugin", name)
	}
	clean := path.Clean(name)
	if clean == ".." || strings.HasPrefix(clean, "../") {
		return "", fmt.Errorf("%s: not a path inside the plugin", name)
	}
	if clean == "." {
		return "", nil
	}
	return clean, nil
}

// filePerm keeps whether a file can be run, and nothing else of its mode.
func filePerm(m fs.FileMode) fs.FileMode {
	if m&0o111 != 0 {
		return 0o755
	}
	return 0o644
}

// copyTree copies the folder src into dst. Links and special files fail it.
func copyTree(src, dst string) error {
	var b budget
	return filepath.WalkDir(src, func(p string, d fs.DirEntry, err error) error {
		if err != nil {
			return err
		}
		rel, err := filepath.Rel(src, p)
		if err != nil {
			return err
		}
		target := filepath.Join(dst, rel)
		info, err := d.Info()
		if err != nil {
			return err
		}
		switch mode := info.Mode(); {
		case mode.IsDir():
			if rel == "." {
				return nil
			}
			if rel == ".git" {
				return filepath.SkipDir
			}
			return os.MkdirAll(target, 0o755)
		case mode.IsRegular():
			if err := b.addFile(); err != nil {
				return err
			}
			f, err := os.Open(p)
			if err != nil {
				return err
			}
			defer f.Close()
			return b.copyLimited(target, f, filePerm(mode))
		default:
			return fmt.Errorf("%s: links and special files aren't allowed in a plugin", rel)
		}
	})
}
