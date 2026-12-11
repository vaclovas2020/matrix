package update

import (
	"bytes"
	"log"
	"os"
	"path/filepath"
	"strings"
	"syscall"
)

const (
	bundleID   = "com.vaclovas2020.matrix"
	bundleName = "matrix.app"
)

// cleanStaging deletes updates that earlier runs downloaded but never
// installed. Wails unpacks an update into a "wails-update-*" folder next to the
// app and forgets about it if the app quits without Restart, so every such run
// would leave another copy in /Applications.
//
// Another running Matrix may still be about to install its copy, so each
// instance holds a shared lock on lockPath and only one that is alone cleans
// up. The returned file keeps that lock; it must stay open while the app runs.
func cleanStaging(dir, lockPath string) (*os.File, error) {
	if err := os.MkdirAll(filepath.Dir(lockPath), 0o700); err != nil {
		return nil, err
	}
	lock, err := os.OpenFile(lockPath, os.O_RDWR|os.O_CREATE, 0o600)
	if err != nil {
		return nil, err
	}
	fd := int(lock.Fd())
	if syscall.Flock(fd, syscall.LOCK_EX|syscall.LOCK_NB) == nil {
		removeStaged(dir)
	}
	if err := syscall.Flock(fd, syscall.LOCK_SH); err != nil {
		lock.Close()
		return nil, err
	}
	return lock, nil
}

// removeStaged deletes the staging folders in dir that hold a copy of Matrix.
// Other Wails apps use the same folder name, so anything else is left alone.
func removeStaged(dir string) {
	staged, _ := filepath.Glob(filepath.Join(dir, "wails-update-*"))
	for _, s := range staged {
		info, err := os.Lstat(s)
		if err != nil || !info.IsDir() {
			continue
		}
		plist, err := os.ReadFile(filepath.Join(s, bundleName, "Contents", "Info.plist"))
		if err != nil || !bytes.Contains(plist, []byte("<string>"+bundleID+"</string>")) {
			continue
		}
		if err := os.RemoveAll(s); err != nil {
			log.Printf("update: remove old download: %v", err)
		}
	}
}

// installDir returns the folder holding the .app bundle that exe runs from, or
// "" if exe is not inside a bundle.
func installDir(exe string) string {
	for p := filepath.Dir(exe); p != filepath.Dir(p); p = filepath.Dir(p) {
		if strings.HasSuffix(p, ".app") {
			return filepath.Dir(p)
		}
	}
	return ""
}

// cleanOldDownloads runs cleanStaging for the running app.
func (s *Service) cleanOldDownloads() {
	exe, err := os.Executable()
	if err != nil {
		return
	}
	if exe, err = filepath.EvalSymlinks(exe); err != nil {
		return
	}
	cache, err := os.UserCacheDir()
	dir := installDir(exe)
	if err != nil || dir == "" {
		return
	}
	s.lock, err = cleanStaging(dir, filepath.Join(cache, bundleID, "instance.lock"))
	if err != nil {
		log.Printf("update: old downloads not cleaned up: %v", err)
	}
}
