package mcp

import (
	"bytes"
	"encoding/json"
	"strconv"
	"strings"

	"github.com/vaclovas2020/matrix/internal/remotefs"
)

const (
	// changeLog is the file, below the home folder, where matrix-cli notes the paths it
	// changed. cli/src/journal.rs writes it and describes it.
	changeLog = ".local/state/matrix/mcp-changes.jsonl"
	// maxChangeLog is the most of it that is read. matrix-cli starts it over long before.
	maxChangeLog = 4 << 20
)

// Changes is whether agents changed files with matrix-cli.
type Changes struct {
	// Cursor is how far the log was read, for the next call.
	Cursor  string `json:"cursor"`
	Changed bool   `json:"changed"`
}

// Changes says whether something in the folder root on the machine of connID was changed with
// matrix-cli since the call that returned cursor. With an empty cursor it only returns one.
//
// It is called every few seconds: nothing is read unless the log has grown.
func (s *Service) Changes(connID, root, cursor string) (Changes, error) {
	// A cursor is the log's id and how much of it was read. Without a log both are empty.
	id, offset, _ := strings.Cut(cursor, ":")
	read, _ := strconv.ParseInt(offset, 10, 64)
	next := Changes{Cursor: cursor}
	data, err := remotefs.ReadHomeFile(s.reg, connID, changeLog, maxChangeLog, func(size int64) bool {
		if size < 0 {
			next.Cursor = ":0"
		}
		return size >= 0 && (cursor == "" || size != read)
	})
	if err != nil || data == nil {
		return next, err
	}
	header, lines, _ := bytes.Cut(data, []byte("\n"))
	var log struct {
		ID string `json:"log"`
	}
	_ = json.Unmarshal(header, &log)
	next.Cursor = log.ID + ":" + strconv.Itoa(len(data))
	if cursor == "" {
		return next, nil
	}
	// A log with another id was started over, so all of it is new.
	if log.ID == id && read <= int64(len(data)) {
		lines = data[read:]
	}
	for line := range bytes.Lines(lines) {
		var change struct {
			Path string `json:"path"`
		}
		if json.Unmarshal(line, &change) == nil && change.Path != "" && related(change.Path, root) {
			next.Changed = true
			break
		}
	}
	return next, nil
}

// related reports whether one of two paths is the other, or somewhere in it.
func related(a, b string) bool {
	a, b = strings.TrimSuffix(a, "/")+"/", strings.TrimSuffix(b, "/")+"/"
	return strings.HasPrefix(a, b) || strings.HasPrefix(b, a)
}
