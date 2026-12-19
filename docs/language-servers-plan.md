# Plan: language server support for plugins

Status: implemented (the first version). TypeScript and JavaScript followed as a built-in
plugin running TypeScript 7's own server (`tsc --lsp`), or `typescript-language-server` for
older versions, with Monaco's worker as the fallback. Differences
from the plan:

- Each client registers its Monaco providers once its server is ready, rather than once per
  language, so that completion and signature help get the trigger characters the server asks
  for. They are taken away when it stops.
- A model is counted as an open file only once `buffers` keeps it, so previews of definitions
  are never opened on the server.
- Whether a server is missing is seen from its exit status (127, command not found) when it
  starts. `Which` is used after the install terminal ends, to check before starting it again.

## Context

Matrix's only language support beyond colouring is for TypeScript and JavaScript. It comes from
Monaco's built-in worker, which checks one file at a time: cross-file checks are off, because
files are opened one by one. Other languages only get syntax colouring.

With this change, a plugin can register a **language server**. Matrix runs it on the machine
where the folder is (this Mac or the SSH host) and connects it to the editor. **Go** ships as a
built-in plugin running `gopls`. It also serves as the example for writing other language
plugins, such as PHP.

The first version covers:

- error and warning squiggles
- completion
- hover
- go to definition, also into files that aren't open
- signature help
- Format Document
- the symbol outline (⇧⌘O)

The status bar shows how many errors and warnings there are. When a server isn't installed,
Matrix offers to install it in a terminal. Rename, find references and quick fixes come in a
later step.

## Decisions taken

| Question | Decision |
| --- | --- |
| Features in the first version | Errors and warnings, completion, hover, go to definition (also into files that aren't open), signature help, Format Document and the symbol outline. Rename, find references and quick fixes come later, as they need edits across many files. |
| Language plugins that ship with it | Go (`gopls`), built in. Other languages come as plugins written against the API. |
| A server that isn't installed | Offer to install it: the plugin gives an install command, which Matrix runs in a terminal. |
| Where problems are shown | Squiggles in the editor and a count in the status bar. A Problems view can come later. |

## 1. Go side: run servers on either machine (`internal/lsp`)

A new bound service, similar to `internal/terminal` but with no terminal attached, because
servers talk over plain stdin/stdout.

- **Start a server.** `Start(ctx, {id, connId, root, command, args, paths})` starts it in the
  folder.
  - On this Mac it runs through a login shell (`$SHELL -l -c`). Apps started from Finder have a
    minimal PATH, so this is needed to find tools like `gopls`.
  - On an SSH host it runs in an SSH session through the user's login shell, quoted with
    `sshconn.ShellQuote`.
  - `paths` puts extra folders in front of PATH, e.g. `$HOME/go/bin`.
- **Messages.** Go splits the server's output into whole messages (`Content-Length` framing)
  and sends each to the window that started it as an `lsp:message` event. Text a shell profile
  prints before the first header is skipped. `Send(id, json)` writes a message to the server.
- **Ending.** `Stop(id)` asks the server to quit, then kills it after a timeout. `lsp:exit`
  reports when a server ended, with the last part of its error output.
- **Cleanup.** Every server closes when its window closes, following the same owner pattern as
  terminals.
- **Checking for a server.** `Which(connId, command, paths)` checks whether the command exists
  on that machine (`command -v` in a login shell), for the install prompt.
- **Tests:**
  - the message splitter, including partial reads, profile noise and size limits.
  - a fake server (the test binary started again in a helper mode), run locally and over
    `internal/testsshd`.
  - To check first: whether testsshd supports running commands without a terminal. If not, it
    gets extended.

## 2. Frontend: an LSP client in Matrix (`frontend/src/lsp/`)

The client is our own rather than `monaco-languageclient`, which would replace our Monaco with
the VS Code API layer. The LSP types come from `vscode-languageserver-protocol`, as types only.

- **`jsonrpc.ts`** handles the messages themselves:
  - requests and their answers.
  - notifications.
  - cancelling a request when Monaco gives up on it (`$/cancelRequest`).
  - the few requests servers send to the client, such as `workspace/configuration` and
    `client/registerCapability`.
- **`client.ts`** runs one server per server registration and open workspace in a window.
  - It is started the first time a file of its language opens.
  - It runs `initialize` with only the features we support, with the workspace folder as the
    root.
  - It is stopped when the workspace closes or disconnects, when its plugin is disabled, or when
    the window closes.
  - If a server crashes, it restarts up to 3 times. After that, its status-bar entry shows that
    it failed.
- **Keeping servers in step with the files.**
  - Monaco's global `onDidCreateModel` and `onWillDisposeModel` events report files opening and
    closing, for models with the `remote:` scheme. The LSP address is `file://` plus the same
    path, which is right on both machines.
  - Edits are sent as incremental changes when the server supports that, otherwise as the whole
    text.
  - Saves come from a small hook added to `buffers.markSaved`.
- **`features.ts`** registers Monaco providers once per language.
  - Each provider asks the server of the model's workspace.
  - LSP and Monaco count lines differently (0-based against 1-based) and use different
    completion kinds and markdown formats, so this file translates between them.
  - Diagnostics become Monaco markers.
- **Go to definition in a file that isn't open:**
  - The definition provider reads the file and makes a preview model, so peek works.
  - `monaco.editor.registerEditorOpener` sends "open" to `openFile`, then moves to the right
    line.
  - `buffers.create` disposes a preview model with the same address before it creates its own.
  - This is the trickiest part, and gets its own tests.

## 3. The plugin API

```js
api.languages.registerServer({
  id: "gopls",
  name: "gopls",
  languages: ["go"],
  command: "gopls",
  args: [],
  paths: ["$HOME/go/bin"],
  initializationOptions: {},
  settings: {}, // answers workspace/configuration
  install: { command: "go install golang.org/x/tools/gopls@latest", label: "Install gopls" },
});
```

- Like every other registration, it returns a disposer. Disabling the plugin stops its servers
  and clears its squiggles.
- **When the server is missing:**
  - The first time, Matrix asks once per server and connection: "gopls isn't installed on
    me@box. Install it?" The answer is Install or Not now.
  - Install runs the plugin's command in a terminal. When that terminal ends, Matrix checks again
    and starts the server.
  - After Not now, the server's status-bar entry stays as "gopls: not installed" and can be
    clicked to ask again.
- `docs/plugins.md` gets a "Language servers" section.

## 4. Status bar

An item shows the error and warning counts across the workspace's open files, e.g.
"⨯ 2 ⚠ 5", and only when there are any. Its tooltip lists each server and its state: starting,
ready, failed or not installed.

## 5. Built-in Go plugin (`frontend/src/plugins/go/`)

It registers `gopls` with the install command above. It is added to `builtinPlugins` in
`main.go` with id `go`, name "Go", so it shows on the Plugins page and can be disabled.

## Tests and checks

- **Go:** tests for the new service. Coverage needs to stay at 90% or above.
- **Frontend:** tests for the message layer, the client and its restarts, document sync, the
  translations, the definition flow with preview models, the install prompt, the status-bar
  counts and the Go plugin. They run against a mocked LSP binding.
- **In the running app, on this repository:**
  - Break some Go code and check for a squiggle.
  - Completion after `os.`, and hover on a function.
  - F12 into a file that isn't open, Format Document, and ⇧⌘O.
  - Disable the Go plugin, and check that the server stops and the squiggles clear.
- **On SSH hosts (tested by hand):** the missing-gopls install flow, and the same features there.

## Size and version

This would be one PR, about the size of the plugins change. It's a feature, so it suggests
bumping the version to 1.8.0 at PR time.

## Later

- Rename, find references and quick fixes, with edits across files.
- A Problems view listing all diagnostics.
- More built-in or marketplace language plugins, such as PHP (`intelephense` or `phpactor`).
