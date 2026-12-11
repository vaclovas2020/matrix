package main

import (
	"embed"
	"log"

	"github.com/vaclovas2020/matrix/internal/git"
	"github.com/vaclovas2020/matrix/internal/remotefs"
	"github.com/vaclovas2020/matrix/internal/sshconn"
	"github.com/vaclovas2020/matrix/internal/terminal"
	"github.com/vaclovas2020/matrix/internal/update"
	"github.com/wailsapp/wails/v3/pkg/application"
)

//go:embed all:frontend/dist
var assets embed.FS

// version is stamped by release builds (-ldflags "-X main.version=1.2.3").
// Development builds keep "dev", which disables auto-update.
var version = "dev"

// titleBarHeight is the height of the compact toolbar on macOS 26 and later; earlier
// versions make it slightly lower, which leaves the buttons less than a pixel off.
const titleBarHeight = 40

// EventCheckForUpdates is emitted when the user picks "Check for Updates…" in the menu.
const EventCheckForUpdates = "menu:check-updates"

func init() {
	application.RegisterEvent[string](EventCheckForUpdates)
}

func main() {
	reg := sshconn.NewRegistry()
	updates := update.NewService(version)

	app := application.New(application.Options{
		Name:        "Matrix",
		Description: "Code editor for local files and remote machines over SSH",
		Services: []application.Service{
			application.NewService(sshconn.NewService(reg)),
			application.NewService(remotefs.NewService(reg)),
			application.NewService(git.NewService(reg)),
			application.NewService(terminal.NewService(reg)),
			application.NewService(updates),
		},
		Assets: application.AssetOptions{
			Handler: application.AssetFileServerFS(assets),
		},
		Mac: application.MacOptions{
			ApplicationShouldTerminateAfterLastWindowClosed: true,
		},
	})

	if err := updates.Attach(app); err != nil {
		log.Printf("auto-update disabled: %v", err)
	}
	app.Menu.Set(appMenu(app))

	app.Window.NewWithOptions(application.WebviewWindowOptions{
		Title:     "Matrix",
		Width:     1400,
		Height:    900,
		MinWidth:  800,
		MinHeight: 500,
		Mac: application.MacWindow{
			// Keep in step with the height of TitleBar in frontend/src/components/Chrome.tsx.
			InvisibleTitleBarHeight: titleBarHeight,
			Backdrop:                application.MacBackdropNormal,
			// The window buttons sit in the middle of an empty toolbar. A compact one
			// is as tall as the app's own title bar; a regular one is taller, which
			// put the buttons below the middle of the title bar.
			TitleBar: application.MacTitleBar{
				AppearsTransparent:   true,
				HideTitle:            true,
				FullSizeContent:      true,
				UseToolbar:           true,
				HideToolbarSeparator: true,
				ToolbarStyle:         application.MacToolbarStyleUnifiedCompact,
			},
		},
		BackgroundColour: application.NewRGB(30, 30, 30),
		URL:              "/",
	})

	if err := app.Run(); err != nil {
		log.Fatal(err)
	}
}

// appMenu builds a minimal macOS menu. Undo/Redo/Select All are intentionally left out of
// the Edit menu so those shortcuts reach Monaco and xterm.js instead of the webview.
func appMenu(app *application.App) *application.Menu {
	menu := application.NewMenu()

	appSub := menu.AddSubmenu("Matrix")
	appSub.AddRole(application.About)
	appSub.Add("Check for Updates…").OnClick(func(*application.Context) {
		app.Event.Emit(EventCheckForUpdates, "")
	})
	appSub.AddSeparator()
	appSub.AddRole(application.ServicesMenu)
	appSub.AddSeparator()
	appSub.AddRole(application.Hide)
	appSub.AddRole(application.HideOthers)
	appSub.AddRole(application.UnHide)
	appSub.AddSeparator()
	appSub.AddRole(application.Quit)

	edit := menu.AddSubmenu("Edit")
	edit.AddRole(application.Cut)
	edit.AddRole(application.Copy)
	edit.AddRole(application.Paste)

	menu.AddRole(application.WindowMenu)
	return menu
}
