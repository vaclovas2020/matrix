# Matrix plugins

A plugin adds to Matrix: a view in the sidebar, buttons in the status bar or the terminal
panel, tabs with pages of its own, options in a new tab, file types and language servers. Plugins are managed on the **Plugins** page (the puzzle
button above the menu button at the bottom of the activity bar, or Matrix › Plugins…).
From there they can be enabled, disabled, uninstalled, installed from a file,
or installed from the marketplace at `marketplace.matrixcode.app`.

Some plugins are built into Matrix: **Claude Code**; **Codex**; **Devin**; **Grok**; **Go**, which runs
`gopls`; **TypeScript**, which runs TypeScript's language server for TypeScript and
JavaScript; and **Resource Monitor**, which shows the CPU and memory in use. They can be disabled but not uninstalled.

> A plugin runs inside Matrix with the same access as Matrix itself: your files, terminals
> and SSH connections. Install only plugins you trust.

## What a plugin is

A plugin is a folder with a `plugin.json` and an ES module:

```
lazygit/
  plugin.json
  index.js
```

To install it, pick the folder or a `.zip` of it in **Install from File…**. The zip may hold
the files at its top, or a single folder that holds them.

### plugin.json

```json
{
  "id": "lazygit",
  "name": "Lazygit",
  "version": "1.0.0",
  "description": "Runs lazygit in a terminal where the workspace is.",
  "author": "Ada Lovelace",
  "main": "index.js",
  "minMatrixVersion": "1.7.0"
}
```

| Field | Required | Meaning |
| --- | --- | --- |
| `id` | yes | Lowercase letters, digits and dashes, at most 64. It can't be the id of a built-in plugin (`claude-code`, `codex`, `devin`, `grok`, `go`, `typescript`, `resource-monitor`). |
| `name` | yes | The name shown on the Plugins page. |
| `version` | yes | Like `1.2.3`. A pre-release or build suffix (`1.2.3-beta.1`) is allowed. |
| `main` | yes | The module to load, a `.js` or `.mjs` file inside the plugin's folder. |
| `description`, `author` | no | Shown on the Plugins page. |
| `minMatrixVersion` | no | The oldest Matrix the plugin works with. Older releases refuse to install it. |

Limits: at most 2,000 files and 50 MB unpacked. Links and special files are refused. A `.git`
folder is left out when a folder is installed.

Installing a plugin whose id is already installed replaces the old version, after Matrix
asks. It stays disabled if it was disabled.

## The module

The module exports `activate`. Matrix calls it in every window, with the plugin API:

```js
// index.js
export function activate(api) {
  api.terminalPanel.registerButton({
    id: "lazygit",
    label: "Lazygit",
    title: ({ where }) => `Run lazygit on ${where}`,
    icon: "branch",
    run: () => api.terminals.open({ command: "lazygit", place: "editor", icon: "branch", tag: "lazygit" }),
  });
}
```

Whatever the plugin registers goes away when it is disabled or uninstalled. `activate` may
also return a function, which is called then, to undo anything else it did. It may be
`async`.

The module is loaded from the plugin's folder (`/_matrix/plugins/<id>/<main>`), so it can
import its other files by relative URL. It can't import packages by name: bundle them in. Use
React through `api.React`, so components run in the app's own React. JSX can be compiled with
`api.React.createElement` as the factory, or the module can call `createElement` itself.

Matrix is styled with Tailwind, which only builds the classes the app itself uses. A plugin can
use those (`text-fg-muted`, `bg-hover`, `px-3` and the like; the built-in plugins in
`frontend/src/plugins` are a guide). For anything else, use `style`, or add a stylesheet of
the plugin's own to `document.head` in `activate` and remove it in the function it returns.

## The API

`api.apiVersion` is `1`. `api.pluginId` is the plugin's id.

### Sidebar views

```js
api.sidebar.registerView({
  id: "notes",            // also kept in a workspace's saved layout
  title: "Notes",         // the activity bar button's tooltip
  icon: "M3 2.5h10v11H3z", // a built-in icon's name, or an SVG path in a 16×16 box
  render: () => h(NotesPanel),
});
```

`render` returns a React node, shown while the view is selected. Until the plugin is loaded,
or after it is disabled, the sidebar shows the files instead.

### Buttons

```js
api.statusBar.registerItem({ id, label, title, icon, iconClass, run });
api.terminalPanel.registerButton({ id, label, title, icon, iconClass, run });
```

`title` (the tooltip) can be a string or a function of the workspace (see `useWorkspace`).
`iconClass` holds classes for the icon, e.g. `"text-orange-400"`. The status bar leaves it
out, because the bar has its own colour. In a window narrower than 1000 pixels it also leaves
out the label of an item with an icon, so give the item a `title`.

A button whose text changes, such as one with a number, can have `render` next to `label`: it
returns a React node, which the button shows in place of the label. Return a component that
uses hooks, so it renders again by itself:

```js
api.statusBar.registerItem({ id: "jobs", label: "Jobs", render: () => h(JobCount), run });
```

Matrix releases up to 1.15.0 don't know `render` and show the label.

### Pages

```js
api.pages.register({
  id: "graphs",           // unique among all plugins' pages
  title: "Graphs",        // the tab's title
  icon: "server",         // the tab's icon; a plain page's when left out
  activityBar: true,      // adds a button for it to the bar at the left edge; none by default
  render: () => h(Graphs),
});
api.pages.open("graphs");  // shows the page, opening its tab if it isn't open yet
api.pages.close("graphs"); // closes its tab, if it is open
```

A page is a tab of the main area, next to the files. Registering one doesn't show it: call
`open`, for example when a button is clicked, or set `activityBar` for a button that opens it,
below the one that hides the sidebar. `render` returns a React node, shown while the
tab is the current one, in an area that scrolls. What a component keeps in its own state is
gone once another tab is shown, so keep outside it what should stay.

`open` fails for a page the plugin hasn't registered. The tab closes when the plugin is
disabled or updated, and isn't opened again when Matrix restarts. Matrix releases up to 1.15.0
don't have `pages`; a plugin that also works without it can call `api.pages?.register(…)`.

The built-in Resource Monitor plugin (`frontend/src/plugins/resource-monitor`) uses both.

### New sessions

```js
api.sessions.registerOption({
  id: "aider",
  label: "New Aider Session",
  detail: ({ where }) => `Aider on ${where}`,
  icon: "sparkle",
  run: () => api.terminals.open({ command: "aider", place: "editor" }),
});
```

The option appears in a blank tab, and in the main area when no tab is open, under New
Terminal.

### File types

A plugin can say which files are in a language, by extension or by name. The language can be
one Matrix knows, which then highlights those files too, or a new one:

```js
api.languages.register({
  id: "objective-c",        // Monaco's id of the language, or a new id
  extensions: [".mm"],
  filenames: [],            // whole names, e.g. ["Podfile"]
});

api.languages.register({
  id: "toy",
  extensions: [".toy"],
  aliases: ["Toy"],         // its names
  tokens: { tokenizer: { root: [[/\blet\b/, "keyword"], [/#.*/, "comment"]] } },
  configuration: { comments: { lineComment: "#" }, brackets: [["{", "}"]] },
});
```

An `id` and at least one extension or name are required. `tokens` is a
[Monarch](https://microsoft.github.io/monaco-editor/monarch.html) definition, and
`configuration` Monaco's `LanguageConfiguration`. Only a new language can have them: the
highlighting of a language Matrix knows, or that another plugin added, can't be replaced.

The last plugin to register an extension or a name has it. Files that are open change to the
language at once, and to the one they had before when the plugin is disabled. Matrix releases
up to 1.11.0 don't have `register`; a plugin that also works without it can call
`api.languages.register?.(…)`.

A language server serves the files of its `languages`, also those added this way.

### Language servers

A plugin can add a language's errors and warnings, completion, hover, go to definition (also
into files that aren't open), signature help, Format Document and the outline (⇧⌘O) by
registering a [language server](https://microsoft.github.io/language-server-protocol/):

```js
api.languages.registerServer({
  id: "gopls",               // unique among all plugins' servers
  name: "gopls",             // shown in the status bar and in messages
  languages: ["go", "go.mod", "go.work"], // Monaco's language ids of the files it serves
  languageIds: {},           // the server's language ids by extension, where they differ
  command: "gopls",
  args: [],
  paths: ["$HOME/go/bin"],   // put in front of PATH; ~ and $VARIABLES are expanded
  initializationOptions: {}, // sent with initialize
  settings: { gopls: {} },   // what workspace/configuration answers, by section
  install: { command: "go install golang.org/x/tools/gopls@latest", label: "Install gopls" },
  docker: {                  // how to run it in Docker instead, which Matrix offers too
    image: "matrix-lsp/gopls",
    dockerfile: "FROM docker.io/library/golang:alpine\nRUN go install golang.org/x/tools/gopls@latest\n",
    command: "gopls",        // in the container; the server's own when left out
    args: [],                // likewise
    volumes: ["matrix-go-mod:/go/pkg/mod"], // mounted too, as docker run -v takes them
    env: { GOTOOLCHAIN: "auto" },           // set in the container
  },
});
```

Only `id`, `name`, `languages` and `command` are required. The server runs where the
workspace is, on the SSH host or on this Mac, in the open folder, through the user's login
shell so that it finds what their profile puts in PATH. It talks LSP over its standard input
and output. It starts the first time a file of its languages opens, and stops when the
workspace closes or disconnects, or when the plugin is disabled, which also clears its
squiggles. A server that crashes is started again up to 3 times; after that, its entry in the
status bar says it failed, and clicking it starts it again.

When the command isn't found, Matrix asks once per server and connection whether to install
it, by running `install.command` in a terminal there. When that terminal ends, Matrix looks for
the server again and starts it. A plugin without `install` gets a message saying the server
isn't installed. Either way, the status bar shows "gopls: not installed", which can be clicked
to ask again.

A server with `docker` can run in a container on the workspace's machine too, of Docker or
of Podman, and the same question offers that: **Install gopls** or **Run in Docker**. Running
in Docker builds the image from `docker.dockerfile` in a terminal there (`docker build --pull
-t <image> -`, or `podman build`) unless it is built already, then starts the server in a
container of it:

```sh
docker run --rm -i --init --security-opt label=disable --name matrix-lsp-<id> -v <folder>:<folder> -w <folder> [-v <volume>]… [-e NAME=value]… <image> <command> <args>…
```

Matrix runs the server with the first of `docker` and `podman` that is there, running, and
has the image, and builds the image with the first that is running. Podman needs nothing more:
it takes the same commands, and finds the image under the name it was built with. The
workspace is mounted at its own path, so files have the same addresses in the container as
outside it. Folders outside the workspace aren't there. `label=disable` turns SELinux's labels
off for the container, which would otherwise keep it from reading the workspace on hosts such
as Fedora; elsewhere it changes nothing. Give the base image's full name in the Dockerfile, as
in `FROM docker.io/library/golang:alpine`, or Podman may ask which registry it is on.

Keep the image small, as it is built on every machine that runs the server: start from a slim
or Alpine base, and build the server in a stage of its own, copying only it into the image, so
the compilers and caches of building it stay behind. The Go plugin's image does both, and keeps
Go itself, which gopls runs, but not Debian's compilers, as one built on `golang:latest` would.

When neither Docker nor Podman is installed or running, or the image isn't built, the server
counts as not installed, and the question offers to build the image or install the server on
the machine itself. The choice is kept per server and machine, for every window. A ready server
that can run in Docker has an entry in the status bar, "gopls" or "gopls · Docker", and
clicking it offers to run it the other way.

The status bar counts the errors and warnings in the open files. Its tooltip lists the servers
and their state. Servers can send their diagnostics, or wait to be asked for them
(`diagnosticProvider`), as TypeScript 7's does: Matrix then asks for each file's when it opens,
and again once edits pause, for every open file when the server says files depend on each
other. A server can do both, as rust-analyzer does, which sends what `cargo check` finds and is
asked for its own: Matrix shows the two together.

The TypeScript plugin's server is a launcher, `sh -c`, that runs in the workspace's folder and
picks one: the project's own TypeScript 7 or later (`node_modules/.bin/tsc --lsp --stdio`),
else the one on PATH, else `typescript-language-server --stdio`, which serves older versions
but can't run TypeScript 7. With none of them, it exits with status 127, as a missing command
does, so Matrix offers the install (`npm install -g typescript`). In Docker, the same launcher
runs in an image of Node with TypeScript 7. The project's own TypeScript 7 is built for the
system it was installed on, so on a Mac its `--version` fails in the container's Linux, and the
image's TypeScript serves it.

Files are opened on the server with Monaco's language id, unless `languageIds` gives another
for their extension. Monaco calls `.tsx` files `typescript`, for example, while TypeScript
needs `typescriptreact` to parse their JSX, so the TypeScript plugin passes
`{ ".tsx": "typescriptreact", ".jsx": "javascriptreact" }`.

Monaco has its own worker for `typescript` and `javascript`, which checks one file at a time.
A server for those languages takes over from it once it is ready: the worker's completion,
hover, signature help, go to definition and outline make way in the files the server has open,
for the features the server offers, and its errors stop for the language. Rename, find
references and quick fixes stay the worker's. Whenever no server is running, as before it
starts, after it stops or fails, or when it isn't installed, the worker does everything again.

The built-in Go plugin (`frontend/src/plugins/go`) is a complete example.

### Terminals

```js
await api.terminals.open({
  command: "lazygit", // typed into the shell once it starts; a plain shell without it
  title: "lazygit",   // defaults to the command's first word
  place: "editor",    // "panel" (default) or "editor", the main area
  icon: "branch",     // the tab's icon
  tag: "lazygit",     // to find the plugin's own terminals again
  session: "…",       // what the terminal resumes, if anything
});
api.terminals.list();   // the open terminals: { id, kind, title, exited, place, icon, tag, session }
api.terminals.show(id); // makes it the current tab and focuses it
api.terminals.close(id);
```

Terminals run where the workspace is: on the SSH host when one is connected, else on this
Mac, in the open folder.

### Workspace and files

```js
api.workspace();    // { connId, root, remote, where }, now
api.useWorkspace(); // the same as a hook; the component renders again when it changes
api.useTerminals(); // hook: the open terminals

await api.fs.listDir("/path");  // [{ name, path, isDir, isSymlink, size, mtime, mode }]
await api.fs.readFile("/path"); // { path, content, mtime, size, binary, tooLarge, image }
```

`where` is the host's label, or `"this Mac"`. The `fs` calls read the machine of the open
workspace, and fail when nothing is connected.

### Commands

```js
const { code, stdout, stderr } = await api.exec("docker", ["ps", "--format", "{{json .}}"], {
  cwd: "/path",    // the workspace's folder by default (the home folder when none is open)
  stdin: "…",      // its input, if any
  timeout: 30000,  // milliseconds; a minute by default, at most ten
});
```

`exec` runs a command where the workspace is: on the SSH host when one is connected, else on
this Mac. The command runs through the user's login shell there, so it finds what their profile
puts in PATH, such as Homebrew's tools. It isn't run in a terminal, so it can't ask for
anything. The arguments are passed as they are, without the shell interpreting them. To run a
pipeline or several commands, run `sh` with `-c` and a script.

A command that fails still resolves: its `code` is its exit status, and 127 means the command
wasn't found. Whatever the login profile prints is left out of `stdout` and `stderr`, and each
is cut off at 16 MB. `exec` rejects when nothing is connected, when the command can't be
started, or when it runs past its timeout, which stops it.

### Feedback and UI

```js
api.toast("Done.");
api.toast("Something failed.", true);
const choice = await api.confirm("Delete it?", "This can't be undone.", [
  { id: "delete", label: "Delete", danger: true },
  { id: "cancel", label: "Cancel", primary: true },
]); // the id picked, or null
// An optional fourth argument is shown below the message in a box of its own, e.g. a command.

const { Icon, Button, IconButton, SectionHeader } = api.ui;
```

The built-in icon names are those in `frontend/src/components/ui.tsx`, e.g. `folder`,
`file`, `terminal`, `server`, `sparkle`, `branch`, `refresh`, `plus`, `trash`, `puzzle`.

## The marketplace

The Plugins page lists what `https://marketplace.matrixcode.app/api/v1/plugins` returns:

```json
{
  "plugins": [
    {
      "id": "lazygit",
      "name": "Lazygit",
      "version": "1.0.0",
      "description": "Runs lazygit in a terminal where the workspace is.",
      "author": "Ada Lovelace",
      "download": "https://github.com/ada/matrix-lazygit/releases/download/v1.0.0/lazygit-1.0.0.zip",
      "sha256": "9f86d081884c7d659a2feaa0c55ad015a3bf4f1b2b0b822cd15d6c15b0f00a08"
    }
  ]
}
```

- `download` is the plugin's `.zip`, absolute or relative to the marketplace's address. It
  must be served over HTTPS.
- `sha256` is the hex SHA-256 digest of that zip. A download that doesn't match isn't
  installed.
- The zip's `plugin.json` must have the listed `id` and `version`.
- Entries without a valid `id`, `version`, `name` or `download` are left out of the list.
  So are the ids of built-in plugins.

The list is read when the Plugins page opens, and again when the user clicks Refresh. It
may be up to 4 MB, and each download up to 20 MB.

### Updates

When the marketplace lists a newer `version` of an installed plugin, the plugin's row on
the Plugins page offers **Update to x.y.z**, and so does its listing. Versions are
compared as `major.minor.patch`; a listed version that is the same as or older than the
installed one is never offered.

Matrix also checks for updates in the background, 20 seconds after it starts and then
every 6 hours, and installs every newer version it finds with the same checks as a
manual install. Each open window then loads the new version and says which plugins were
updated. **Update plugins automatically** on the Plugins page turns this off; the setting
is kept in `plugins.json` as `"autoUpdate": false`.

### Publishing a plugin

The marketplace doesn't host the zips: each plugin is a `.zip` attached to a release of its
own GitHub repository, and the list links that release asset. The list is curated: to have
a plugin listed, [open an issue](https://github.com/vaclovas2020/matrix/issues/new?template=marketplace-listing.yml)
in this repository with the "List a plugin on the marketplace" template.

- Attach the plugin's `.zip` to a published GitHub release, as an asset. A release should
  have only that one `.zip`, or the marketplace can't tell which one is the plugin. GitHub's
  "Source code" archives don't count, and can't be listed.
- The zip is checked as Matrix checks it when it installs one: `plugin.json` at its top or
  in its single folder, the rules and limits above, at most 20 MB.
- When a plugin is listed, the marketplace pins the SHA-256 of its zip. Never replace the
  asset of a release that is out: Matrix would refuse the changed download. Release a new
  version instead.
- Every release needs a newer `version` in `plugin.json` (like `1.2.3`; only the three
  numbers count when versions are compared).
- After that, the marketplace looks for a newer release of every listed plugin every few
  hours and lists it by itself, once it passes the same checks. Drafts and pre-releases
  aren't picked up. A release that fails the checks is skipped, and the version listed
  before stays.
