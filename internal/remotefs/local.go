package remotefs

import (
	"context"
	"os"
	"path"
	"path/filepath"

	"github.com/wailsapp/wails/v3/pkg/application"
)

// LocalID is the connection ID that selects this Mac's filesystem instead of an SSH host.
const LocalID = "local"

// LocalSelection is what the user picked in the open dialog: the folder to show and, if
// they picked a file, the file to edit in it. Root is empty when the dialog was cancelled.
type LocalSelection struct {
	Root string `json:"root"`
	File string `json:"file"`
}

// PickLocal asks the user for a file or folder on this Mac, in a sheet of the window that asks.
func (s *Service) PickLocal(ctx context.Context) (LocalSelection, error) {
	app := application.Get()
	win := app.Window.Current()
	if w, ok := ctx.Value(application.WindowKey).(application.Window); ok {
		win = w
	}
	p, err := app.Dialog.OpenFile().
		CanChooseFiles(true).
		CanChooseDirectories(true).
		CanCreateDirectories(true).
		ShowHiddenFiles(true).
		SetMessage("Choose a file or folder to edit").
		SetButtonText("Open").
		AttachToWindow(win).
		PromptForSingleSelection()
	if err != nil || p == "" {
		return LocalSelection{}, err
	}
	return localSelection(p)
}

func localSelection(p string) (LocalSelection, error) {
	st, err := os.Stat(p)
	if err != nil {
		return LocalSelection{}, err
	}
	dir := p
	if !st.IsDir() {
		dir = path.Dir(p)
	}
	root, err := filepath.EvalSymlinks(dir)
	if err != nil {
		return LocalSelection{}, err
	}
	sel := LocalSelection{Root: root}
	if !st.IsDir() {
		sel.File = path.Join(root, path.Base(p))
	}
	return sel, nil
}
