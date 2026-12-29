# Matrix

A macOS code editor built with Wails 3: Go backend (`internal/`), React + TypeScript frontend (`frontend/`), and `matrix-cli`, an MCP server for coding agents in Rust (`cli/`). It edits local folders or folders on SSH hosts.

## Workflow

1. Make the change on `main` in the working tree and run the checks below.
2. When the change is something to see in the app, run it so I can try it myself, and wait for me to say it works. I test SSH behaviour on my own hosts.
3. Commit, push and open a PR only when I ask.
4. Merge only when I ask, and only after CI passes.

## Editing files

When the `matrix` MCP server's tools are available (`mcp__matrix__*` in Claude Code, where they may have to be loaded with ToolSearch first), use them for files in this repo instead of the built-in file tools or shell commands, so the editor shows each change at once:

- Read and list: `read_file`, `list_directory`
- Create and change: `create_file`, `create_directory`, `edit_file` for a part of a file, `write_file` for all of it
- Move and delete: `move_path`, `delete_path` (it deletes for good, so check the target first)

They only reach the workspace open in Matrix. Use the usual tools for files outside it, for searching, for `git` and for commands that write files themselves, such as `gofmt -w` or `cargo fmt`. When the matrix tools aren't available, use the usual tools for everything.

## Checks

Run what CI runs (`.github/workflows/ci.yml`) before committing:

- Go: `gofmt -l .` (must list nothing), `go mod tidy -diff` (must show nothing), `go test -tags server -cover ./internal/...`
- Frontend, in `frontend/`: `npx tsc --noEmit`, `npm run lint`, `npm run test:coverage`
- Rust, in `cli/`: `cargo fmt --check`, `cargo clippy --all-targets -- -D warnings`, `cargo test --locked`

After changing Go code, also check it for gopls warnings and errors, which CI doesn't run but the editor shows: `gopls check $(git ls-files '*.go')` from the repo root must list nothing. Fix what it reports before committing, in the code rather than with a `//nolint` comment, which gopls ignores.

CI fails when coverage drops below a minimum: 90% of Go statements (leaving out `internal/testsshd`), set by `MIN_COVERAGE` in `ci.yml`, and the frontend thresholds in `frontend/vitest.config.ts`. It shows the coverage in each job's summary.

Add or update tests with every fix or feature: Go tests next to the code, frontend tests as `*.test.ts(x)` next to the file, Rust tests in the module or in `cli/tests/`.

## Running the app

`task` isn't installed, so run the dev command directly from the repo root, in the background:

```sh
wails3 dev -config ./build/config.yml -port 9245
```

## Version bump

Before opening a PR that changes the app, ask me whether to bump the version, as I sometimes collect several PRs into one release. Suggest a patch bump for fixes (0.5.0 → 0.5.1) or a minor bump for features (0.5.1 → 0.6.0). A bump goes in the same commit as the change, and touches all three files:

- `build/config.yml`: `version: "x.y.z"`
- `build/darwin/Info.plist` and `build/darwin/Info.dev.plist`: `CFBundleShortVersionString` and `CFBundleVersion`

`matrix-cli` has a version of its own, in `cli/Cargo.toml` (and `cli/Cargo.lock`). Raise it only when `cli/` changes what the program does: the MCP Tools page offers an update wherever an older one is installed.

PRs that only touch CI or build tooling don't bump it. I tag releases (`vX.Y.Z`) myself.

## Commits and PRs

- Branch from `main` with a short kebab-case name describing the change, e.g. `fix-remote-terminal-size`.
- One commit per change. The subject is an imperative sentence without a trailing period, e.g. "Size remote terminals to their tab when they open".
- In the commit body, explain in plain prose what the user saw, why it happened and what changed now. Wrap it at 72 columns. When the version is bumped, end with "Bump the version to x.y.z."
- The PR title is the commit subject. The PR body starts with a one-line summary that says whether the version is bumped. Then come `##` sections per change, with **Cause** and **Fix** bullets for bugs, and a `## Testing` section. That section says which tests were added, what passes, and what was or wasn't checked in the running app.
- Squash-merge with the subject `<title> (#N)`, then switch to `main`, pull and delete the local branch. GitHub deletes the remote branch.
