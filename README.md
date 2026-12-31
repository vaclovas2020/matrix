# Matrix

![Matrix Main Window](Screenshot.png)

A macOS code editor for working on remote machines over SSH and on local files, built with [Wails 3](https://v3.wails.io) (Go) and React 19 + TypeScript 7.

- **SSH workspaces**: connect to hosts from `~/.ssh/config` or type `user@host:port`. It tries ssh-agent and your `~/.ssh` keys first, then asks for a key passphrase or password if it needs one. Unknown host keys are shown for you to confirm and are added to `~/.ssh/known_hosts`. A changed key is refused. `ProxyJump` works for a single hop.
- **Local files**: press ⌘O (or **Open File or Folder…** in the sidebar) to edit files on your Mac. A file opens together with its folder. One workspace is open at a time, so opening a local folder disconnects from the remote host after asking you.
- **File tree**: folders load as you expand them. Right-click to create, rename, delete or copy a path. `.git` is not shown, and what git ignores is dimmed.
- **Git**: stage files and commit, fetch, pull, push, and switch or create branches (click the branch name in the status bar; the icons next to it fetch, pull and push), for local folders and on the remote host (which needs `git` installed). If nothing is staged, **Commit All** commits every change. Pull follows your `pull.rebase` and `pull.ff` settings and merges if you have none. **Git → Auto-Fetch** and **Git → Auto-Pull**, both off at first, ask the remote for new commits every 3 minutes. Auto-Fetch only updates the number of commits to pull in the status bar. Auto-Pull also brings them in, but never merges or rebases: it does nothing while your branch has commits that aren't pushed, files have unsaved edits, or uncommitted changes are in the way. Fetching, pulling and opening the branch list also drop remote branches that were deleted on the remote; your local branches stay. The × next to a local branch in the branch list deletes it, after asking; if the remote still has the branch, Matrix offers to delete it there too. Click a file in **Staged** or **Changes** to see its changes side by side or inline (a conflicted file opens for editing instead). **History** at the bottom of the Git sidebar lists the commits of the current branch; click one for its message and the files it changed, and a file for how that commit changed it. Git can't ask for a password or passphrase here, so fetching, pulling and pushing need an SSH agent or a credential helper on the machine where the folder is.
- **Sidebar**: the icons at the left edge switch between files, Git and the views plugins add. Click the current icon again, or press ⌘B, to hide the sidebar.
- **Editor**: Monaco, the editor from VS Code, bundled locally. Saves are atomic (write to a temp file, then rename) and keep the file's permissions. If the file changed on disk since you opened it, you're asked what to do. Binary files and files over 10 MB are not opened for editing.
- **Integrated terminal**: xterm.js tabs. Each tab runs either a login shell on the remote host, starting in the opened folder, or a local shell on your Mac (starting in the opened folder if it is local). Drag a terminal tab up next to the file tabs (or use the arrow on the tab) to work with it in the main area, and back again; whatever runs in it keeps running. A tab closes by itself when its shell ends; it stays open only if the connection dropped, the shell was killed, or it failed to start, so you can see why. Shift+Enter inserts a newline, which Claude Code, Codex, Devin and Grok understand.
- **Plugins**: the puzzle button in the activity bar, or **Matrix → Plugins…**, lists the plugins, to enable, disable or uninstall them, and installs new ones from a `.zip` or folder, or from the marketplace at marketplace.matrixcode.app. Plugins can add sidebar views, buttons in the status bar and terminal panel, tabs with their own pages, and options in a new tab. A plugin runs with Matrix's own access to your files, terminals and SSH connections, so install only ones you trust. See [docs/plugins.md](docs/plugins.md) to write one.
- **Claude Code**, a plugin built into Matrix (it can be disabled, not uninstalled): the **Claude Code** button in the terminal panel opens a tab there and runs `claude`; the one in the status bar does the same in the main area. The Claude view in the sidebar lists the Claude Code sessions of the open folder, to continue or remove them.
- **Codex**, **Devin** and **Grok**, plugins like the one for Claude Code, for OpenAI's Codex, Cognition's Devin CLI and xAI's Grok: they run `codex`, `devin` and `grok`, and their views in the sidebar list the sessions of the open folder, to continue or remove them. Sessions of Devin Cloud aren't listed. Each of the four plugins offers to install its program where the folder is when it's missing.
- **Resource Monitor**, also a built-in plugin: the status bar shows the CPU and memory in use on the SSH host you are connected to (Linux or macOS), else on your Mac. Click either, or the chip icon in the left bar, for a tab with graphs of the last 5 minutes. Windows on the same machine show the same readings.
- **MCP Tools**: `matrix-cli`, an [MCP](https://modelcontextprotocol.io) server that comes with Matrix, gives coding agents tools to list, read, create, edit, move and delete files. The **MCP Tools** page (the wrench in the left bar) installs it in `~/.local/bin`, on this Mac or on the SSH host you are connected to (macOS, or Linux on x86-64 or ARM64), and adds it to Claude Code, Codex, Devin and Grok there; it lists those whose plugins are enabled. The tools only reach the folder the agent was started in, and never change what is in `.git`. Matrix shows the changes made with them within seconds; tabs with unsaved edits keep yours.
- **Light and dark mode** follow the macOS appearance setting.
- **Auto-update**: checks GitHub Releases at startup and every 6 hours. A newer version is downloaded and installed in the background; a **Restart to update** button then appears in the status bar (Matrix never restarts on its own). Use **Matrix → Check for Updates…** to check manually. Updates must be signed with the project's release key, or they are refused.

## Install

Download `Matrix-<version>.pkg` from [Releases](https://github.com/vaclovas2020/matrix/releases/latest) and open it. It needs macOS 13 or later and installs Matrix in Applications. Releases are signed with Developer ID and notarized by Apple.

## Shortcuts

| Keys | Action |
| --- | --- |
| ⌘O | Open a local file or folder |
| ⌘S | Save |
| ⌘W | Close the current file or terminal tab in the main area |
| ⌘B | Show or hide the sidebar |
| ⌘↩ (in commit message) | Commit |
| ⌃\` | Show or hide the terminal |
| ⌃⇧\` | New terminal |
| ⌘K (in terminal) | Clear terminal |

## Development

Requirements: Go 1.27.5+, Node 22.22+, 24.15+ or 26+, Wails 3 CLI (`wails3`), Rust through [rustup](https://rustup.rs) (for `matrix-cli`; `cli/rust-toolchain.toml` gets the targets it is built for).

```sh
wails3 dev          # run with hot reload
wails3 build        # build bin/matrix
wails3 package      # build Matrix.app
go test ./internal/...
go generate .       # once, for clangd to check dockmenu_darwin.m in the editor
cd frontend
npx tsc --noEmit
npm test            # Vitest; npm run test:watch reruns on changes
npm run lint        # Oxlint
cd ../cli
cargo test
cargo clippy --all-targets
```

Frontend tests sit next to the code as `*.test.ts(x)`. They run in jsdom, and `frontend/src/test/setup.ts` replaces the Go backend with mocks.

## Releases

Releases are built by GitHub Actions (`.github/workflows/release.yml`) when you push a version tag:

```sh
git tag v0.1.0
git push origin v0.1.0
```

The workflow builds a universal (Apple Silicon + Intel) app with the version number stamped in, signs it with Developer ID and has Apple notarize it. It then publishes the zip that auto-update uses (signed with the release key), a signed and notarized `.pkg` for manual installs, and `checksums.txt`. Tags like `v0.2.0-beta.1` become pre-releases, which auto-update ignores.

**One-time setup:** add these repository secrets (GitHub → Settings → Secrets and variables → Actions):

| Secret | Value |
| --- | --- |
| `UPDATE_SIGNING_KEY` | Contents of `~/.config/matrix/update-signing.key` on the maintainer's Mac |
| `MACOS_CERTS_P12` | Base64 of one `.p12` file holding the **Developer ID Application** and **Developer ID Installer** certificates with their private keys |
| `MACOS_CERTS_PASSWORD` | Password of that `.p12` file |
| `NOTARY_KEY_P8` | Contents of an App Store Connect **team** API key file (`AuthKey_….p8`, Developer role) |
| `NOTARY_KEY_ID` | ID of that API key |
| `NOTARY_ISSUER_ID` | Issuer ID shown above the list of API keys |

Keep a backup of the update signing key: if it's lost, installed copies can't auto-update to builds signed with a new key. The matching public key is `PublicKey` in `internal/update/service.go`; `go run ./cmd/updatesign` creates keys and signs or verifies files.

To build a signed installer on your own Mac, with both certificates in your keychain and `NOTARY_KEY_FILE`, `NOTARY_KEY_ID` and `NOTARY_ISSUER_ID` set:

```sh
wails3 task darwin:package:universal VERSION=0.1.0
wails3 task darwin:sign:app
wails3 task darwin:notarize:app
wails3 task darwin:create:pkg VERSION=0.1.0
wails3 task darwin:notarize:pkg VERSION=0.1.0
```

The installer hands the app to the logged-in user (`build/darwin/pkg/scripts/postinstall`). Without that it would belong to root and auto-update couldn't replace it.

Local builds report version `dev` and never auto-update.

## Layout

```
main.go                     app setup, macOS menu
internal/sshconn            SSH connections, auth, known_hosts, ~/.ssh/config
internal/remotefs           file operations, over SFTP or on the local disk
internal/git                git commands, over SSH or on this Mac
internal/terminal           local PTY and remote SSH shells, output streamed as events
internal/plugins            installed plugins, their settings, the marketplace, and serving their files
internal/mcp                installing matrix-cli, adding it to agents, and noticing its changes
internal/update             auto-update from signed GitHub Releases
internal/testsshd           in-process SSH/SFTP server used by the tests
cmd/updatesign              release signing key tool
cli                         matrix-cli, the MCP server for coding agents (Rust)
frontend/src                React UI (Tailwind CSS v4, Monaco, xterm.js, zustand)
frontend/src/plugins        the plugin API and host, and the built-in plugins (Claude Code, Codex, Devin, Grok, Go, TypeScript)
docs/plugins.md             how to write a plugin, and the marketplace's API
frontend/bindings           generated by `wails3 generate bindings`
build/appicon.svg           app icon source, rendered to build/appicon.png (1024px)
build/appicon.icon          Icon Composer version (macOS 26 Liquid Glass; needs Xcode 26 to compile)
```

To change the icon, edit `build/appicon.svg`, render it to `build/appicon.png` at 1024×1024, then run `wails3 task common:generate:icons`.
