// Runs against the real Monaco, to check that each file keeps its own text and cursor.
import { act, fireEvent, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { About, FS, Git, Plugins, Term, Updates, type FileDiff } from "../api";
import * as buffers from "../buffers";
import { monaco } from "../monaco-setup";
import { useGit } from "../git";
import { ABOUT_KEY, CHANGELOG_KEY, MCP_KEY, PLUGINS_KEY, diffKey, isBlank, openDiff, openPage, pageKey, termKey, useApp } from "../store";
import { contribute } from "../plugins/registry";
import * as terminals from "../terminals";
import { change, content, gitStatus, openFileTab, remote, target, termTab } from "../test/fixtures";
import { withClaudeCode } from "../test/plugins";
import { EditorArea } from "./EditorArea";

vi.mock("../monaco-setup", async () => {
  const real = await import("monaco-editor/editor/editor.api");
  // The minimap and the scrollbar's ruler are painted on canvases, which jsdom doesn't have.
  const create: typeof real.editor.create = (host, options) =>
    real.editor.create(host, { ...options, minimap: { enabled: false }, overviewRulerLanes: 0 });
  const createDiffEditor: typeof real.editor.createDiffEditor = (host, options) =>
    real.editor.createDiffEditor(host, { ...options, renderOverviewRuler: false, overviewRulerLanes: 0 });
  return { monaco: { ...real, editor: { ...real.editor, create, createDiffEditor } } };
});
vi.mock("../terminals");

const a = "/repo/a.txt";
const b = "/repo/b.txt";
const editor = () => monaco.editor.getEditors()[0];
// What the build says it is. Asked once per file, so every test gets the same.
const build = { version: "1.3.0", build: "", wails: "", go: "1.27.5", os: "macOS 27.2", arch: "Intel" };

beforeEach(() => withClaudeCode());

beforeEach(() => {
  vi.mocked(About.Info).mockResolvedValue(build);
  vi.mocked(terminals.attach).mockReturnValue(() => {});
  buffers.create(a, "first\nfile", () => {});
  buffers.create(b, "second", () => {});
  useApp.setState(
    { ...useApp.getInitialState(), conn: remote, target, root: "/repo", files: [openFileTab(a), openFileTab(b)], active: a },
    true,
  );
});

describe("editor", () => {
  it("shows the text of the current tab", async () => {
    render(<EditorArea />);
    expect(editor().getValue()).toBe("first\nfile");
    await userEvent.click(screen.getByText("b.txt"));
    expect(useApp.getState().active).toBe(b);
    expect(editor().getValue()).toBe("second");
  });

  it("remembers the cursor of each file", () => {
    render(<EditorArea />);
    act(() => editor().setPosition({ lineNumber: 2, column: 3 }));
    expect(useApp.getState().cursor).toEqual({ line: 2, col: 3 });
    act(() => useApp.setState({ active: b }));
    expect(useApp.getState().cursor).toEqual({ line: 1, col: 1 });
    act(() => useApp.setState({ active: a }));
    expect(useApp.getState().cursor).toEqual({ line: 2, col: 3 });
  });

  it("moves to a definition once its file shows", () => {
    render(<EditorArea />);
    buffers.revealWhenShown(b, { startLineNumber: 1, startColumn: 3, endLineNumber: 1, endColumn: 5 });
    act(() => useApp.setState({ active: b }));
    expect(useApp.getState().cursor).toEqual({ line: 1, col: 5 });
    expect(editor().getSelection()?.toString()).toBe("[1,3 -> 1,5]");
  });

  it("shows a notice for a file that can't be edited", () => {
    useApp.setState({ files: [openFileTab("/repo/x.bin", { notice: "This file is binary" })], active: "/repo/x.bin" });
    render(<EditorArea />);
    expect(screen.getByText("This file is binary")).toBeInTheDocument();
    expect(editor().getModel()).toBeNull();
    expect(useApp.getState()).toMatchObject({ cursor: null, language: "" });
  });

  it("shows the file's language, also when a plugin adds its type", () => {
    render(<EditorArea />);
    expect(useApp.getState().language).toBe("plaintext");
    act(() => monaco.languages.register({ id: "notes", filenames: ["a.txt"] }));
    expect(useApp.getState().language).toBe("notes");
  });

  it("is removed together with the component", () => {
    render(<EditorArea />).unmount();
    expect(monaco.editor.getEditors()).toHaveLength(0);
  });
});

describe("tabs", () => {
  it("closes with the button or a middle click", async () => {
    render(<EditorArea />);
    await userEvent.click(screen.getAllByTitle("Close (⌘W)")[0]);
    expect(useApp.getState()).toMatchObject({ active: b });
    expect(buffers.get(a)).toBeUndefined();
    fireEvent(screen.getByTitle(b), new MouseEvent("auxclick", { bubbles: true, button: 1 }));
    await vi.waitFor(() => expect(useApp.getState().files).toEqual([]));
    expect(screen.getByText("Select a file to edit")).toBeInTheDocument();
  });

  it("shows what kind of file each tab is, also for a diff", () => {
    useApp.setState({ files: [openFileTab(a), openFileTab("/repo/main.go")] });
    openDiff({ root: "/repo", file: { path: "src/app.ts", origPath: "", status: "M" }, commit: null, staged: false });
    render(<EditorArea />);
    const kind = (title: string) => screen.getByTitle(title).querySelector("[data-icon]");
    expect(kind(a)).toHaveAttribute("data-icon", "fileText");
    expect(kind("/repo/main.go")).toHaveAttribute("data-icon", "fileCode");
    expect(kind("/repo/main.go")).toHaveClass("size-3.5", "text-cyan-600");
    expect(kind("src/app.ts — Changes: staged ↔ working tree")).toHaveAttribute("data-icon", "fileCode");
  });

  it("gives the app's pages an info icon, and a blank tab a page", async () => {
    render(<EditorArea />);
    act(() => openPage(ABOUT_KEY));
    act(() => openPage(CHANGELOG_KEY));
    await userEvent.click(screen.getByRole("button", { name: "New tab" }));
    const icon = (title: string) => screen.getByText(title).closest("div")!.querySelector("[data-icon]");
    expect(icon("About Matrix")).toHaveAttribute("data-icon", "fileInfo");
    expect(icon("Release Notes")).toHaveAttribute("data-icon", "fileInfo");
    expect(icon("New Tab")).toHaveAttribute("data-icon", "file");
  });

  it("shows terminals of the main area next to the files", async () => {
    useApp.setState({ terms: [termTab("t1", { place: "editor" }), termTab("t2")] });
    render(<EditorArea />);
    expect(screen.queryByText("t2")).not.toBeInTheDocument();
    await userEvent.click(screen.getByText("t1"));
    expect(useApp.getState().active).toBe("term:t1");
    expect(editor().getModel()).toBeNull();
    await userEvent.click(screen.getByTitle("Move to terminal panel"));
    expect(useApp.getState()).toMatchObject({ active: b, activeTerm: "t1", terminalOpen: true });
    expect(Term.Close).not.toHaveBeenCalled();
  });
});

describe("with no tabs", () => {
  beforeEach(() => useApp.setState({ files: [], active: null }));

  it.each([
    ["without a workspace", { conn: null, root: null }],
    ["before a folder is open", { root: null }],
    ["in an open folder", {}],
  ])("names the version %s", async (_name, over) => {
    useApp.setState(over);
    render(<EditorArea />);
    expect(await screen.findByText("Version 1.3.0")).toBeInTheDocument();
  });

  it("offers a new terminal or Claude Code session only in an open folder", () => {
    for (const [over, offered] of [
      [{ conn: null, root: null }, false],
      [{ root: null }, false],
      [{}, true],
    ] as const) {
      useApp.setState({ conn: remote, root: "/repo", ...over });
      const { unmount } = render(<EditorArea />);
      expect(screen.queryByText("A shell on me@box") !== null).toBe(offered);
      expect(screen.queryByText("Claude Code on me@box") !== null).toBe(offered);
      // What it said before stays.
      expect(screen.getByText("⌘O")).toBeInTheDocument();
      unmount();
    }
  });

  it.each([
    ["New Terminal", ""],
    ["New Claude Code Session", "claude"],
  ])("opens %s in the main area", async (label, command) => {
    vi.mocked(Term.Open).mockResolvedValue(undefined);
    vi.mocked(terminals.create).mockReturnValue({ cols: 80, rows: 24 });
    render(<EditorArea />);
    await userEvent.click(screen.getByRole("button", { name: new RegExp(label) }));
    expect(Term.Open).toHaveBeenCalledWith(expect.objectContaining({ kind: "remote", cwd: "/repo", command }));
    const [term] = useApp.getState().terms;
    expect(term.place).toBe("editor");
    expect(useApp.getState().active).toBe(termKey(term.id));
    expect(screen.queryByText("A shell on me@box")).not.toBeInTheDocument();
  });
});

it.each([
  ["without a workspace", { conn: null, root: null }, /connect to a host from the sidebar/],
  ["before a folder is open", { root: null }, "Open a remote folder"],
  ["before a file is open", {}, "Select a file to edit"],
])("says what to do next %s", (_name, over, text) => {
  useApp.setState({ files: [], active: null, ...over });
  render(<EditorArea />);
  expect(screen.getByText(text)).toBeInTheDocument();
});

describe("markdown", () => {
  const md = "/repo/README.md";

  beforeEach(() => {
    localStorage.removeItem("matrix.markdownPreview");
    buffers.create(md, "# Read me\n\nHello", () => {});
    useApp.setState({ files: [openFileTab(md), openFileTab(a)], active: md, markdownPreview: false });
  });

  it("switches between the text and the preview, without the editor in preview", async () => {
    const user = userEvent.setup();
    render(<EditorArea />);
    expect(editor().getValue()).toBe("# Read me\n\nHello");
    expect(screen.getByRole("button", { name: "Code" })).toHaveAttribute("aria-pressed", "true");

    await user.click(screen.getByRole("button", { name: "Preview" }));
    expect(screen.getByRole("heading", { name: "Read me" })).toBeInTheDocument();
    expect(editor().getModel()).toBeNull();
    expect(localStorage.getItem("matrix.markdownPreview")).toBe("1");

    await user.click(screen.getByRole("button", { name: "Code" }));
    expect(screen.queryByRole("heading", { name: "Read me" })).not.toBeInTheDocument();
    expect(editor().getValue()).toBe("# Read me\n\nHello");
  });

  it("keeps the choice for other markdown files, and shows other files as text", async () => {
    useApp.setState({ markdownPreview: true });
    render(<EditorArea />);
    expect(screen.getByRole("heading", { name: "Read me" })).toBeInTheDocument();
    await userEvent.click(screen.getByText("a.txt"));
    expect(editor().getValue()).toBe("first\nfile");
    expect(screen.queryByRole("button", { name: "Preview" })).not.toBeInTheDocument();
  });
});

describe("images", () => {
  it("shows an image in place of the editor", () => {
    useApp.setState({ files: [openFileTab("/repo/logo.png", { image: { size: 10 } }), openFileTab(a)], active: "/repo/logo.png" });
    render(<EditorArea />);
    expect(screen.getByRole("img", { name: "logo.png" })).toBeInTheDocument();
    expect(editor().getModel()).toBeNull();
  });
});

describe("blank tabs", () => {
  const newTab = () => screen.getByRole("button", { name: "New tab" });

  it("open from the + after the last tab, only while a folder is open", async () => {
    vi.mocked(Term.Open).mockResolvedValue(undefined);
    const { unmount } = render(<EditorArea />);
    expect(newTab().previousElementSibling).toHaveAttribute("title", b);
    await userEvent.click(newTab());
    const [key] = useApp.getState().blanks;
    expect(useApp.getState().active).toBe(key);
    expect(editor().getModel()).toBeNull();
    expect(newTab().previousElementSibling).toHaveTextContent("New Tab");
    expect(screen.getByText("A shell on me@box")).toBeInTheDocument();
    expect(screen.getByText("Claude Code on me@box")).toBeInTheDocument();
    unmount();

    for (const over of [{ root: null }, { conn: null, root: null }]) {
      useApp.setState({ ...over, blanks: [] });
      const { unmount } = render(<EditorArea />);
      expect(screen.queryByRole("button", { name: "New tab" })).not.toBeInTheDocument();
      unmount();
    }
  });

  it("show the tab bar in an open folder with no tabs, and say where things run", async () => {
    useApp.setState({ conn: { ...remote, id: "local", label: "This Mac" }, files: [], active: null });
    render(<EditorArea />);
    await userEvent.click(newTab());
    expect(screen.getByText("A shell on this Mac")).toBeInTheDocument();
  });

  it.each([
    ["New Terminal", ""],
    ["New Claude Code Session", "claude"],
  ])("turn into what is picked: %s", async (label, command) => {
    vi.mocked(Term.Open).mockResolvedValue(undefined);
    vi.mocked(terminals.create).mockReturnValue({ cols: 80, rows: 24 });
    render(<EditorArea />);
    await userEvent.click(newTab());
    await userEvent.click(screen.getByRole("button", { name: new RegExp(label) }));
    expect(Term.Open).toHaveBeenCalledWith(expect.objectContaining({ kind: "remote", cwd: "/repo", command }));
    const [term] = useApp.getState().terms;
    expect(useApp.getState()).toMatchObject({ blanks: [], active: termKey(term.id) });
    expect(screen.queryByText("New Tab")).not.toBeInTheDocument();
  });

  it("close with the button or a middle click", async () => {
    render(<EditorArea />);
    await userEvent.click(newTab());
    await userEvent.click(newTab());
    expect(useApp.getState().blanks).toHaveLength(2);
    const tabs = () => screen.getAllByText("New Tab").map((t) => t.closest("div")!);
    // Another tab is in front: picking a blank one shows it.
    await userEvent.click(tabs()[0]);
    expect(useApp.getState().active).toBe(useApp.getState().blanks[0]);
    await userEvent.click(within(tabs()[0]).getByTitle("Close (⌘W)"));
    fireEvent(tabs()[0], new MouseEvent("auxclick", { bubbles: true, button: 1 }));
    expect(useApp.getState().blanks).toEqual([]);
    expect(isBlank(useApp.getState().active)).toBe(false);
  });
});

describe("About Matrix", () => {
  it("shows its tab after the others, and closes it", async () => {
    render(<EditorArea />);
    act(() => openPage(ABOUT_KEY));
    expect(await screen.findByText("Version 1.3.0")).toBeInTheDocument();
    // A build that doesn't know its Wails version leaves the line out.
    expect(screen.queryByText("Wails")).not.toBeInTheDocument();
    expect(screen.getByText("macOS 27.2 (Intel)")).toBeInTheDocument();
    // The last tab, before the button that opens a new one.
    const tab = screen.getByText("About Matrix").closest("div")!;
    expect(tab.nextElementSibling).toBe(screen.getByRole("button", { name: "New tab" }));
    await userEvent.click(within(tab).getByTitle("Close (⌘W)"));
    expect(screen.queryByText("About Matrix")).not.toBeInTheDocument();
    expect(useApp.getState()).toMatchObject({ pages: [], active: b });
  });

  it("sits next to the release notes, each with its own tab", async () => {
    vi.mocked(Updates.Releases).mockResolvedValue([]);
    render(<EditorArea />);
    act(() => openPage(ABOUT_KEY));
    act(() => openPage(CHANGELOG_KEY));
    expect(await screen.findByText("No releases yet.")).toBeInTheDocument();
    await userEvent.click(screen.getByText("About Matrix"));
    expect(useApp.getState().active).toBe(ABOUT_KEY);
    expect(screen.queryByText("No releases yet.")).not.toBeInTheDocument();
    // The tab, before the About page's own link to the release notes.
    fireEvent(screen.getAllByText("Release Notes")[0], new MouseEvent("auxclick", { bubbles: true, button: 1 }));
    expect(useApp.getState().pages).toEqual([ABOUT_KEY]);
  });

  it("opens the Plugins page in a tab of its own", async () => {
    vi.mocked(Plugins.Catalogue).mockResolvedValue([]);
    render(<EditorArea />);
    act(() => openPage(PLUGINS_KEY));
    expect(screen.getByRole("heading", { name: "Plugins" })).toBeInTheDocument();
    expect(await screen.findByText("The marketplace has no plugins yet.")).toBeInTheDocument();
    // Its tab, before the button that opens a new one.
    expect(screen.getByText("Plugins", { selector: "span" }).closest("div")!.nextElementSibling).toBe(screen.getByRole("button", { name: "New tab" }));
  });

  it("opens the MCP Tools page in a tab of its own", () => {
    render(<EditorArea />);
    act(() => openPage(MCP_KEY));
    expect(screen.getByRole("heading", { name: "MCP Tools" })).toBeInTheDocument();
    expect(screen.getByText("MCP Tools", { selector: "span" })).toBeInTheDocument();
  });

  it("is the only tab when nothing else is open", () => {
    useApp.setState({ files: [], active: null });
    render(<EditorArea />);
    expect(screen.getByText("Select a file to edit")).toBeInTheDocument();
    act(() => openPage(ABOUT_KEY));
    expect(screen.queryByText("Select a file to edit")).not.toBeInTheDocument();
    expect(screen.getByText("About Matrix")).toBeInTheDocument();
  });
});

it("shows a plugin's page in a tab with its title and icon", async () => {
  const remove = contribute("pages", "p", { id: "graphs", title: "Graphs", icon: "server", render: () => <p>Up and down</p> });
  const removePlain = contribute("pages", "p", { id: "plain", title: "Plain", render: () => <p>Nothing much</p> });
  render(<EditorArea />);
  act(() => openPage(pageKey("graphs")));
  act(() => openPage(pageKey("plain")));
  expect(screen.getByText("Nothing much")).toBeInTheDocument();
  expect(screen.queryByText("Up and down")).not.toBeInTheDocument();
  const tab = (name: string) => screen.getByText(name).closest("div")!;
  expect(tab("Plain").querySelector("[data-icon=fileInfo]")).toBeInTheDocument();
  expect(tab("Graphs").querySelector("[data-icon=server]")).toBeInTheDocument();
  await userEvent.click(screen.getByText("Graphs"));
  expect(screen.getByText("Up and down")).toBeInTheDocument();
  await userEvent.click(within(tab("Graphs")).getByTitle("Close (⌘W)"));
  expect(screen.queryByText("Up and down")).not.toBeInTheDocument();
  act(removePlain);
  expect(screen.queryByText("Plain")).not.toBeInTheDocument();
  act(remove);
});

describe("diffs", () => {
  let n = 0;
  /** Opens a diff tab of a new commit, so that nothing is left from other tests. */
  const show = (result: Partial<FileDiff> | Error, file = { path: "src/app.ts", origPath: "", status: "M" }) => {
    const hash = String(++n).padStart(40, "0");
    const diff: FileDiff = { original: "", modified: "", binary: false, tooLarge: false, ...result };
    if (result instanceof Error) vi.mocked(Git.CommitDiff).mockRejectedValue(result);
    else vi.mocked(Git.CommitDiff).mockResolvedValue(diff);
    act(() => openDiff({ root: "/repo", file, commit: { hash, shortHash: hash.slice(-7), subject: "Fix the bug" }, staged: false }));
    return { hash, key: diffKey(hash, file.path) };
  };
  const diffEditor = () => monaco.editor.getDiffEditors()[0];

  it("compares the file before and after the commit", async () => {
    render(<EditorArea />);
    const { hash, key } = show({ original: "old\n", modified: "new\n" });
    expect(Git.CommitDiff).toHaveBeenCalledWith("c1", "/repo", hash, expect.objectContaining({ path: "src/app.ts" }));
    await vi.waitFor(() => expect(diffEditor().getModel()?.modified.getValue()).toBe("new\n"));
    const model = diffEditor().getModel()!;
    expect(model.original.getValue()).toBe("old\n");
    // Named after the file, for Monaco to pick its language.
    expect(model.modified.uri.path).toBe(`/${hash}/modified/src/app.ts`);
    expect(screen.getByText("src/app.ts")).toBeInTheDocument();
    expect(screen.getByText("Fix the bug")).toBeInTheDocument();
    expect(screen.queryByText("Loading…")).not.toBeInTheDocument();

    // Back to a file, and to the diff again without reading it again.
    await userEvent.click(screen.getByText("a.txt"));
    expect(monaco.editor.getDiffEditors()).toHaveLength(0);
    expect(editor().getValue()).toBe("first\nfile");
    act(() => useApp.setState({ active: key }));
    await vi.waitFor(() => expect(diffEditor().getModel()?.original.getValue()).toBe("old\n"));
    expect(Git.CommitDiff).toHaveBeenCalledOnce();
  });

  it("shows changes inline or side by side, as last chosen", async () => {
    render(<EditorArea />);
    show({ original: "a", modified: "b" });
    await userEvent.click(await screen.findByRole("button", { name: "Inline" }));
    expect(screen.getByRole("button", { name: "Side by Side" })).toBeInTheDocument();
    expect(localStorage.getItem("matrix.diffInline")).toBe("1");
  });

  it("shows the old name of a renamed file, and opens the file as it is now", async () => {
    vi.mocked(FS.ReadFile).mockResolvedValue(content("now"));
    render(<EditorArea />);
    show({ original: "x", modified: "x" }, { path: "lib/new.go", origPath: "lib/old.go", status: "R" });
    expect(screen.getByText("lib/old.go → lib/new.go")).toBeInTheDocument();
    await vi.waitFor(() => expect(diffEditor().getModel()?.original.uri.path).toMatch(/\/original\/lib\/old\.go$/));
    await userEvent.click(screen.getByRole("button", { name: "Open File" }));
    await vi.waitFor(() => expect(useApp.getState().active).toBe("/repo/lib/new.go"));
  });

  it("says why there is nothing to compare", async () => {
    render(<EditorArea />);
    show({ binary: true });
    expect(await screen.findByText("This is a binary file, with no text to compare.")).toBeInTheDocument();
    show(new Error("fatal: bad object"));
    expect(await screen.findByText("fatal: bad object")).toBeInTheDocument();
  });

  it("forgets the diff when its tab closes", async () => {
    render(<EditorArea />);
    const { key } = show({ original: "old", modified: "new" });
    await vi.waitFor(() => expect(diffEditor().getModel()).not.toBeNull());
    const uris = Object.values(diffEditor().getModel()!).map((m: monaco.editor.ITextModel) => m.uri.toString());
    await userEvent.click(screen.getAllByTitle("Close (⌘W)")[2]);
    expect(useApp.getState().diffs.find((d) => d.key === key)).toBeUndefined();
    await vi.waitFor(() => expect(monaco.editor.getModels().map((m) => m.uri.toString())).not.toContain(uris[0]));
    expect(monaco.editor.getDiffEditors()).toHaveLength(0);
  });

  it("compares changes not committed yet, and reads them again when the status changes", async () => {
    useGit.setState({ status: gitStatus({ files: [change("notes.md", { worktree: "?" })] }) });
    vi.mocked(Git.ChangeDiff).mockResolvedValue({ original: "", modified: "draft", binary: false, tooLarge: false });
    render(<EditorArea />);
    act(() => openDiff({ root: "/repo", file: { path: "notes.md", origPath: "", status: "?" }, commit: null, staged: false }));
    expect(screen.getByText("Changes: staged ↔ working tree")).toBeInTheDocument();
    expect(screen.getByText("changes")).toBeInTheDocument(); // in the tab
    await vi.waitFor(() => expect(diffEditor().getModel()?.modified.getValue()).toBe("draft"));
    expect(Git.ChangeDiff).toHaveBeenCalledWith(
      "c1",
      "/repo",
      { path: "notes.md", origPath: "", index: "", worktree: "?", conflict: false },
      false,
    );
    const model = diffEditor().getModel()!.modified;

    // Staged and changed again: the same models, with what is there now.
    vi.mocked(Git.ChangeDiff).mockResolvedValue({ original: "draft", modified: "final", binary: false, tooLarge: false });
    act(() => useGit.setState({ status: gitStatus({ files: [change("notes.md", { index: "A", worktree: "M" })] }) }));
    await vi.waitFor(() => expect(model.getValue()).toBe("final"));
    expect(diffEditor().getModel()!.original.getValue()).toBe("draft");
    expect(diffEditor().getModel()!.modified).toBe(model);
    expect(Git.ChangeDiff).toHaveBeenLastCalledWith("c1", "/repo", expect.objectContaining({ worktree: "M" }), false);
  });
});
