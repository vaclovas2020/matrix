package main

import (
	"embed"
	"log"

	"github.com/vaclovas2020/matrix/internal/about"
	"github.com/vaclovas2020/matrix/internal/git"
	"github.com/vaclovas2020/matrix/internal/lsp"
	"github.com/vaclovas2020/matrix/internal/mcp"
	"github.com/vaclovas2020/matrix/internal/menu"
	"github.com/vaclovas2020/matrix/internal/plugins"
	"github.com/vaclovas2020/matrix/internal/remotefs"
	"github.com/vaclovas2020/matrix/internal/resources"
	"github.com/vaclovas2020/matrix/internal/shell"
	"github.com/vaclovas2020/matrix/internal/sshconn"
	"github.com/vaclovas2020/matrix/internal/terminal"
	"github.com/vaclovas2020/matrix/internal/update"
	"github.com/vaclovas2020/matrix/internal/window"
	"github.com/vaclovas2020/matrix/internal/winstate"
	"github.com/wailsapp/wails/v3/pkg/application"
	"github.com/wailsapp/wails/v3/pkg/events"
)

//go:embed all:frontend/dist
var assets embed.FS

// version is stamped by release builds (-ldflags "-X main.version=1.2.3").
// Development builds keep "dev", which disables auto-update.
var version = "dev"

// titleBarHeight is the height of the compact toolbar on macOS 26 and later; earlier
// versions make it slightly lower, which leaves the buttons less than a pixel off.
const titleBarHeight = 40

// Events of the Matrix menu.
const (
	// EventAbout is sent to the window that shows About Matrix.
	EventAbout = "menu:about"
	// EventReleaseNotes is sent to the window that shows the release notes.
	EventReleaseNotes = "menu:release-notes"
	// EventPlugins is sent to the window that shows the Plugins page.
	EventPlugins = "menu:plugins"
	// EventCheckForUpdates is emitted when the user picks "Check for Updates…" in the menu,
	// or "Restart to Update…" once an update is ready.
	EventCheckForUpdates = "menu:check-updates"
	// Edit › Undo, Redo and Find/Replace, and Git › Pull, Push and Fetch, are sent to the
	// window in front.
	EventUndo  = "menu:undo"
	EventRedo  = "menu:redo"
	EventFind  = "menu:find"
	EventPull  = "menu:pull"
	EventPush  = "menu:push"
	EventFetch = "menu:fetch"
	// Git › Auto-Pull and Auto-Fetch carry whether the item is checked now. The setting is
	// the same in every window, so any one of them can be told.
	EventAutoPull  = "menu:auto-pull"
	EventAutoFetch = "menu:auto-fetch"
)

func init() {
	application.RegisterEvent[string](EventAbout)
	application.RegisterEvent[string](EventReleaseNotes)
	application.RegisterEvent[string](EventPlugins)
	application.RegisterEvent[string](EventCheckForUpdates)
	application.RegisterEvent[string](EventUndo)
	application.RegisterEvent[string](EventRedo)
	application.RegisterEvent[string](EventFind)
	application.RegisterEvent[string](EventPull)
	application.RegisterEvent[string](EventPush)
	application.RegisterEvent[string](EventFetch)
	application.RegisterEvent[bool](EventAutoPull)
	application.RegisterEvent[bool](EventAutoFetch)
}

// newWindowOffset is how far a new window sits below and right of the one in front, so
// it doesn't hide it exactly.
const newWindowOffset = 28

// Windows other than the first load this URL. The first one reopens the last workspace.
const newWindowURL = "/?new"

// builtinPlugins are the plugins that come with Matrix. The frontend has their code
// (frontend/src/plugins); they can be disabled but not uninstalled.
var builtinPlugins = []plugins.Manifest{{
	ID:          "claude-code",
	Name:        "Claude Code",
	Description: "Runs Claude Code in a terminal, and lists the Claude sessions of the open folder in the sidebar to continue or remove them.",
	Author:      "Matrix",
}, {
	ID:          "codex",
	Name:        "Codex",
	Description: "Runs OpenAI's Codex in a terminal, and lists the Codex sessions of the open folder in the sidebar to continue or remove them.",
	Author:      "Matrix",
}, {
	ID:          "devin",
	Name:        "Devin",
	Description: "Runs Devin CLI in a terminal, and lists the Devin sessions of the open folder in the sidebar to continue or remove them.",
	Author:      "Matrix",
}, {
	ID:          "grok",
	Name:        "Grok",
	Description: "Runs xAI's Grok in a terminal, and lists the Grok sessions of the open folder in the sidebar to continue or remove them.",
	Author:      "Matrix",
}, {
	ID:          "go",
	Name:        "Go",
	Description: "Checks Go code as you type, with completion, hover, go to definition, formatting and the outline, using gopls where the folder is.",
	Author:      "Matrix",
}, {
	ID:          "typescript",
	Name:        "TypeScript",
	Description: "Checks TypeScript and JavaScript across the whole project as you type, with completion, hover, go to definition, formatting and the outline, using the language server built into TypeScript 7, or typescript-language-server for older versions, where the folder is. Without one, the editor's own checks of one file at a time apply.",
	Author:      "Matrix",
}, {
	ID:          "resource-monitor",
	Name:        "Resource Monitor",
	Description: "Shows how much CPU and memory is in use in the status bar, on the SSH host you are connected to or on this Mac. Click them for graphs of the last minutes.",
	Author:      "Matrix",
}}

// windowOwner is a service that ends what a window started when the window closes.
type windowOwner interface{ WindowClosed(windowID uint) }

func main() {
	reg := sshconn.NewRegistry()
	ssh := sshconn.NewService(reg)
	terms := terminal.NewService(reg)
	servers := lsp.NewService(reg)
	windows := window.NewService()
	updates := update.NewService(version)
	files := remotefs.NewService(reg)
	plugs := plugins.NewService(version, builtinPlugins)
	commands := shell.NewService(reg)
	layout := openLayout()
	menus := menu.NewService(func() []string {
		var aliases []string
		for _, h := range ssh.ListHosts() {
			aliases = append(aliases, h.Alias)
		}
		return aliases
	})

	app := application.New(application.Options{
		Name:        "Matrix",
		Description: "Code editor for local files and remote machines over SSH",
		Services: []application.Service{
			application.NewService(ssh),
			application.NewService(files),
			application.NewService(git.NewService(reg)),
			application.NewService(terms),
			application.NewService(servers),
			application.NewService(commands),
			application.NewService(mcp.NewService(reg, commands)),
			application.NewService(resources.NewService(reg, commands)),
			application.NewService(updates),
			application.NewService(windows),
			application.NewService(menus),
			application.NewService(about.NewService(version)),
			application.NewService(plugs),
		},
		// Windows with unsaved files are asked first, one by one.
		ShouldQuit: windows.ShouldQuit,
		Assets: application.AssetOptions{
			Handler: application.AssetFileServerFS(assets),
			// Images shown in tabs, and the files of installed plugins.
			Middleware: application.ChainMiddleware(remotefs.ImageMiddleware(files), plugins.Middleware(plugs)),
		},
		Mac: application.MacOptions{
			ApplicationShouldTerminateAfterLastWindowClosed: true,
		},
		OnShutdown: func() {
			if err := layout.Flush(); err != nil {
				log.Printf("saving the window state: %v", err)
			}
		},
	})

	if err := updates.Attach(app); err != nil {
		log.Printf("auto-update disabled: %v", err)
	}
	windows.SetQuit(app.Quit)
	owners := []windowOwner{servers, ssh, terms}
	open := func(url string) { newWindow(app, url, windows, owners, layout) }
	openWindow := func() { open(newWindowURL) }
	app.Menu.Set(appMenu(app, menus, windows, updates, openWindow))
	// Picks up edits to ~/.ssh/config made while Matrix was in the background.
	app.Event.OnApplicationEvent(events.Mac.ApplicationDidBecomeActive, func(*application.ApplicationEvent) {
		menus.RefreshHosts()
	})
	installDockMenu(dockActions{
		newWindow:   openWindow,
		openLocal:   func() { open(menu.PickWindowURL) },
		hosts:       menus.Hosts,
		connectHost: func(alias string) { open(menu.HostWindowURL(alias)) },
		recent:      menus.Recent,
		openRecent:  func(key string) { open(menu.WindowURL(key)) },
		clearRecent: func() {
			// The window keeps the tabs of the workspace it has open.
			if w := windows.LastUsed(); w != nil {
				window.Emit(w, menu.EventClearRecent, "")
			}
		},
		closeWorkspace: func() {
			// Brought to the front, as closing a remote workspace asks first.
			if w := windows.LastUsed(); w != nil {
				w.Focus()
				window.Emit(w, menu.EventCloseWorkspace, "")
			}
		},
		closeWindow: func() {
			if w := windows.LastUsed(); w != nil {
				w.Close()
			}
		},
	})
	open("/")

	if err := app.Run(); err != nil {
		log.Fatal(err)
	}
}

// openLayout reads the window state saved when Matrix last ran.
func openLayout() *winstate.Store {
	path, err := winstate.DefaultPath()
	if err != nil {
		log.Printf("window state not remembered: %v", err)
	}
	return winstate.Open(path)
}

// newWindow opens an editor window loading url. A window opened while another is in
// front gets its size and sits a little below and right of it; otherwise it opens as the
// window the user last worked in was left: its size and place, maximised or full screen.
// A window with unsaved files asks before it closes. When it closes, the terminals and
// SSH connections it opened close too.
func newWindow(app *application.App, url string, windows *window.Service, owners []windowOwner, layout *winstate.Store) {
	opts := application.WebviewWindowOptions{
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
		URL:              url,
		// Files from Finder can be dropped on the folders of the file tree.
		EnableFileDrop: true,
	}
	restore := func(winstate.Tracked) {}
	if front := app.Window.Current(); front != nil {
		if screen, err := front.GetScreen(); err == nil && screen != nil {
			x, y := front.RelativePosition()
			opts.Width, opts.Height = front.Size()
			opts.InitialPosition = application.WindowXY
			opts.Screen = screen
			opts.X, opts.Y = x+newWindowOffset, y+newWindowOffset
		}
	} else if st, ok := layout.Saved(); ok {
		restore = winstate.Apply(&opts, st, screenBounds(app))
	}
	w := app.Window.NewWithOptions(opts)
	windows.Add(w)
	w.OnWindowEvent(events.Common.WindowFocus, func(*application.WindowEvent) { windows.Focused(w.ID()) })
	restore(w)
	layout.Track(w)
	w.RegisterHook(events.Common.WindowClosing, func(e *application.WindowEvent) {
		if windows.Closing(w.ID()) {
			e.Cancel()
		}
	})
	w.OnWindowEvent(events.Common.WindowFilesDropped, func(e *application.WindowEvent) {
		if drop, ok := remotefs.Dropped(e.Context().DroppedFiles(), e.Context().DropTargetDetails()); ok {
			window.Emit(w, remotefs.EventFilesDropped, drop)
		}
	})
	w.OnWindowEvent(events.Common.WindowClosing, func(*application.WindowEvent) {
		for _, o := range owners {
			o.WindowClosed(w.ID())
		}
	})
}

// screenBounds returns where the screens are, in the coordinates of Window.Position.
func screenBounds(app *application.App) []application.Rect {
	var rects []application.Rect
	for _, s := range app.Screen.GetAll() {
		rects = append(rects, s.Bounds)
	}
	return rects
}

// showTab asks the window in front to open a tab, by sending it event. With none in
// front, as when all are minimized, one of them is brought back to show it.
func showTab(app *application.App, event string) {
	w := app.Window.Current()
	if w == nil {
		for _, other := range app.Window.GetAll() {
			w = other
			break
		}
		if w == nil {
			return
		}
		w.Show()
		w.Focus()
	}
	window.Emit(w, event, "")
}

// appMenu builds a minimal macOS menu, with a Git menu for the workspace in front and a
// Help menu. Undo, Redo and Find/Replace in the Edit menu are not the standard items,
// which act on the webview and would miss Monaco's own undo history and find: they ask
// the window in front, which acts on what has the focus there. Select All is left out so
// ⌘A reaches Monaco and xterm.js.
func appMenu(app *application.App, menus *menu.Service, windows *window.Service, updates *update.Service, openWindow func()) *application.Menu {
	root := application.NewMenu()

	appSub := root.AddSubmenu("Matrix")
	appSub.Add("About Matrix").OnClick(func(*application.Context) {
		showTab(app, EventAbout)
	})
	appSub.Add("Release Notes…").OnClick(func(*application.Context) {
		showTab(app, EventReleaseNotes)
	})
	appSub.Add("Plugins…").OnClick(func(*application.Context) {
		showTab(app, EventPlugins)
	})
	// Once an update is ready, the item restarts into it, which the window asks about.
	updateItem := appSub.Add(updates.MenuLabel()).OnClick(func(*application.Context) {
		// Only the window in front reports the result; with none, every window does.
		window.Emit(app.Window.Current(), EventCheckForUpdates, "")
	})
	updates.OnReady(func() { updateItem.SetLabel(updates.MenuLabel()) })
	appSub.AddSeparator()
	appSub.AddRole(application.Quit)

	file := root.AddSubmenu("File")
	file.Add("New Window").SetAccelerator("CmdOrCtrl+Shift+N").OnClick(func(*application.Context) {
		openWindow()
	})
	menus.Attach(root, file, func() window.Target {
		// A nil Window must not become a non-nil Target.
		if w := app.Window.Current(); w != nil {
			return w
		}
		return nil
	})
	// ⌘W closes the tab in front, so closing the window takes Shift too. Closing this way
	// asks about unsaved files, as the window's close button does.
	file.Add("Close Window").SetAccelerator("CmdOrCtrl+Shift+W").OnClick(func(*application.Context) {
		if w := app.Window.Current(); w != nil {
			w.Close()
		}
	})

	// Only the window in front is told; with none, nobody is.
	toFront := func(event string) func(*application.Context) {
		return func(*application.Context) {
			if w := app.Window.Current(); w != nil {
				window.Emit(w, event, "")
			}
		}
	}
	edit := root.AddSubmenu("Edit")
	undo := edit.Add("Undo").SetAccelerator("CmdOrCtrl+Z").OnClick(toFront(EventUndo))
	redo := edit.Add("Redo").SetAccelerator("CmdOrCtrl+Shift+Z").OnClick(toFront(EventRedo))
	edit.AddSeparator()
	edit.AddRole(application.Cut)
	edit.AddRole(application.Copy)
	edit.AddRole(application.Paste)
	edit.AddSeparator()
	find := edit.Add("Find/Replace").SetAccelerator("CmdOrCtrl+F").OnClick(toFront(EventFind))

	git := root.AddSubmenu("Git")
	pull := git.Add("Pull").OnClick(toFront(EventPull))
	push := git.Add("Push").OnClick(toFront(EventPush))
	fetch := git.Add("Fetch").OnClick(toFront(EventFetch))
	git.AddSeparator()
	setting := func(event string) func(*application.Context) {
		return func(ctx *application.Context) {
			if w := windows.LastUsed(); w != nil {
				window.Emit(w, event, ctx.IsChecked())
			}
		}
	}
	// The frontend remembers these and says in its menu state whether they are checked.
	autoPull := git.AddCheckbox("Auto-Pull", false).OnClick(setting(EventAutoPull))
	autoFetch := git.AddCheckbox("Auto-Fetch", false).OnClick(setting(EventAutoFetch))

	// Enabled when the window in front says it can carry them out.
	show := func(st window.MenuState) {
		undo.SetEnabled(st.Undo)
		redo.SetEnabled(st.Redo)
		find.SetEnabled(st.Find)
		pull.SetEnabled(st.Pull)
		push.SetEnabled(st.Push)
		fetch.SetEnabled(st.Fetch)
		autoPull.SetChecked(st.AutoPull)
		autoFetch.SetChecked(st.AutoFetch)
	}
	show(window.MenuState{})
	windows.SetMenu(show)

	root.AddRole(application.WindowMenu)
	menu.AddHelp(root, version, app.Browser.OpenURL)
	return root
}
