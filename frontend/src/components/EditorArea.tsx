import { useEffect, useRef } from "react";
import { monaco } from "../monaco-setup";
import * as buffers from "../buffers";
import {
  BLANK_TITLE,
  canPreview,
  closeBlank,
  closeDiff,
  closeFile,
  closePage,
  closeTerminal,
  hasWorkspace,
  isEditable,
  moveTerminal,
  openBlank,
  openInMain,
  pageKey,
  pageTitle,
  pluginPage,
  setMarkdownPreview,
  termKey,
  useApp,
  type DiffTab,
  type Page,
  type TermTab,
} from "../store";
import { monacoTheme, useSystemDark } from "../theme";
import { useAboutInfo, versionLabel } from "../about";
import { useContributions } from "../plugins/registry";
import { AboutView } from "./AboutView";
import { BlankView, NewSessionOptions } from "./BlankView";
import { ChangelogView } from "./ChangelogView";
import { McpView } from "./McpView";
import { PluginsView } from "./PluginsView";
import { DiffView, diffTitle } from "./DiffView";
import { FileTypeIcon } from "./FileTypeIcon";
import { ImageView } from "./ImageView";
import { MarkdownPreview } from "./MarkdownPreview";
import { TermDropZone, TerminalView, termDragProps } from "./TerminalPanel";
import { Icon } from "./ui";

export function EditorArea() {
  const files = useApp((s) => s.files);
  const diffs = useApp((s) => s.diffs);
  const active = useApp((s) => s.active);
  const allTerms = useApp((s) => s.terms);
  const terms = allTerms.filter((t) => t.place === "editor");
  const activeFile = files.find((f) => f.path === active);
  const activeTerm = terms.find((t) => termKey(t.id) === active);
  const activeDiff = diffs.find((d) => d.key === active);
  const pages = useApp((s) => s.pages);
  const activePage = pages.find((p) => p === active);
  const activePluginPage = useContributions((s) => s.pages.find((p) => pageKey(p.id) === activePage));
  const blanks = useApp((s) => s.blanks);
  const activeBlank = blanks.find((k) => k === active);
  const workspace = useApp(hasWorkspace);
  const previewable = useApp((s) => canPreview(s));
  const previewing = useApp((s) => s.markdownPreview) && previewable;

  return (
    <div className="relative flex h-full flex-col bg-app">
      {files.length + diffs.length + terms.length + pages.length + blanks.length > 0 || workspace ? (
        <div className="flex h-9 shrink-0 overflow-x-auto bg-panel [&::-webkit-scrollbar]:h-1">
          {files.map((f) => {
            const isActive = f.path === active;
            return (
              <div
                key={f.path}
                title={f.path}
                onClick={() => useApp.setState({ active: f.path })}
                onAuxClick={(e) => e.button === 1 && void closeFile(f.path)}
                className={`group flex max-w-60 min-w-0 shrink-0 cursor-pointer items-center gap-1.5 border-r border-line pr-1.5 pl-3 ${
                  isActive ? "bg-app text-fg" : "text-fg-muted hover:bg-hover"
                }`}
              >
                <FileTypeIcon name={f.name} small />
                <span className="truncate">{f.name}</span>
                <button
                  className="grid size-5 place-items-center rounded hover:bg-hover"
                  title="Close (⌘W)"
                  onClick={(e) => {
                    e.stopPropagation();
                    void closeFile(f.path);
                  }}
                >
                  {f.dirty ? (
                    <span className="size-2 rounded-full bg-fg group-hover:hidden" />
                  ) : null}
                  <Icon name="close" className={`size-3.5 ${f.dirty ? "hidden group-hover:block" : isActive ? "" : "invisible group-hover:visible"}`} />
                </button>
              </div>
            );
          })}
          {diffs.map((d) => (
            <DiffTabButton key={d.key} tab={d} active={d === activeDiff} />
          ))}
          {terms.map((t) => (
            <TermTabButton key={t.id} tab={t} active={t === activeTerm} />
          ))}
          {pages.map((p) => (
            <PageTabButton key={p} page={p} active={p === activePage} />
          ))}
          {blanks.map((k) => (
            <BlankTabButton key={k} tabKey={k} active={k === activeBlank} />
          ))}
          {workspace && (
            <button
              type="button"
              title="New tab"
              aria-label="New tab"
              onClick={openBlank}
              className="grid w-9 shrink-0 place-items-center text-fg-muted hover:bg-hover hover:text-fg"
            >
              <Icon name="plus" className="size-4" />
            </button>
          )}
          {previewable && <PreviewToggle previewing={previewing} />}
        </div>
      ) : null}
      <div className="relative min-h-0 flex-1">
        {/* Without the editor's model in preview, so typing can't change text that isn't shown. */}
        <CodeEditor path={activeFile && isEditable(activeFile) && !previewing ? activeFile.path : null} />
        {previewing && <MarkdownPreview path={activeFile!.path} />}
        {activeFile?.image && <ImageView file={activeFile} />}
        {activeFile?.notice && (
          <div className="absolute inset-0 grid place-items-center bg-app text-fg-muted">{activeFile.notice}</div>
        )}
        {activeDiff && <DiffView tab={activeDiff} />}
        {activePage === "about" && <AboutView />}
        {activePage === "changelog" && <ChangelogView />}
        {activePage === "mcp" && <McpView />}
        {activePage === "plugins" && <PluginsView />}
        {activePluginPage && (
          <div key={activePluginPage.id} className="absolute inset-0 overflow-auto bg-app">
            {activePluginPage.render()}
          </div>
        )}
        {activeBlank && <BlankView tabKey={activeBlank} />}
        {!activeFile && !activeTerm && !activeDiff && !activePage && !activeBlank && <EmptyState />}
        {terms.map((t) => (
          <TerminalView key={t.id} id={t.id} visible={t === activeTerm} />
        ))}
      </div>
      <TermDropZone place="editor" />
    </div>
  );
}

/** Tab of a diff: a file as a commit changed it. */
function DiffTabButton({ tab, active }: { tab: DiffTab; active: boolean }) {
  const name = tab.file.path.split("/").pop() ?? tab.file.path;
  const source = tab.commit?.shortHash ?? (tab.staged ? "staged" : "changes");
  return (
    <div
      title={`${tab.file.path} — ${diffTitle(tab)}`}
      onClick={() => useApp.setState({ active: tab.key })}
      onAuxClick={(e) => e.button === 1 && closeDiff(tab.key)}
      className={`group flex max-w-60 min-w-0 shrink-0 cursor-pointer items-center gap-1.5 border-r border-line pr-1.5 pl-3 ${
        active ? "bg-app text-fg" : "text-fg-muted hover:bg-hover"
      }`}
    >
      {/* The label after the name tells a diff from the file. */}
      <FileTypeIcon name={name} small />
      <span className="truncate">{name}</span>
      <span className={`shrink-0 text-[11px] text-fg-muted ${tab.commit ? "font-mono" : ""}`}>{source}</span>
      <button
        className={`grid size-5 place-items-center rounded hover:bg-hover ${active ? "" : "invisible group-hover:visible"}`}
        title="Close (⌘W)"
        onClick={(e) => {
          e.stopPropagation();
          closeDiff(tab.key);
        }}
      >
        <Icon name="close" className="size-3.5" />
      </button>
    </div>
  );
}

/** Switches a markdown file between its text and its preview, for every markdown file. */
function PreviewToggle({ previewing }: { previewing: boolean }) {
  const option = (label: string, preview: boolean) => (
    <button
      type="button"
      aria-pressed={previewing === preview}
      title={`Show ${preview ? "Preview" : "Code"} (⇧⌘V)`}
      onClick={() => setMarkdownPreview(preview)}
      className={`rounded px-2 py-0.5 text-[12px] ${previewing === preview ? "bg-selected text-fg" : "text-fg-muted hover:bg-hover hover:text-fg"}`}
    >
      {label}
    </button>
  );
  return (
    <div className="sticky right-0 ml-auto flex shrink-0 items-center gap-0.5 bg-panel px-2">
      {option("Code", false)}
      {option("Preview", true)}
    </div>
  );
}

/** Tab of one of the app's pages, such as About Matrix, or of a page a plugin added. */
function PageTabButton({ page, active }: { page: Page; active: boolean }) {
  const icon = pluginPage(page)?.icon ?? "fileInfo";
  return (
    <div
      onClick={() => useApp.setState({ active: page })}
      onAuxClick={(e) => e.button === 1 && closePage(page)}
      className={`group flex max-w-60 min-w-0 shrink-0 cursor-pointer items-center gap-1.5 border-r border-line pr-1.5 pl-3 ${
        active ? "bg-app text-fg" : "text-fg-muted hover:bg-hover"
      }`}
    >
      <Icon name={icon} data-icon={icon} className="size-3.5" />
      <span className="truncate">{pageTitle(page)}</span>
      <button
        className={`grid size-5 place-items-center rounded hover:bg-hover ${active ? "" : "invisible group-hover:visible"}`}
        title="Close (⌘W)"
        onClick={(e) => {
          e.stopPropagation();
          closePage(page);
        }}
      >
        <Icon name="close" className="size-3.5" />
      </button>
    </div>
  );
}

/** Tab of a blank tab, which offers what to open in it. */
function BlankTabButton({ tabKey, active }: { tabKey: string; active: boolean }) {
  return (
    <div
      onClick={() => useApp.setState({ active: tabKey })}
      onAuxClick={(e) => e.button === 1 && closeBlank(tabKey)}
      className={`group flex max-w-60 min-w-0 shrink-0 cursor-pointer items-center gap-1.5 border-r border-line pr-1.5 pl-3 ${
        active ? "bg-app text-fg" : "text-fg-muted hover:bg-hover"
      }`}
    >
      <Icon name="file" data-icon="file" className="size-3.5" />
      <span className="truncate">{BLANK_TITLE}</span>
      <button
        className={`grid size-5 place-items-center rounded hover:bg-hover ${active ? "" : "invisible group-hover:visible"}`}
        title="Close (⌘W)"
        onClick={(e) => {
          e.stopPropagation();
          closeBlank(tabKey);
        }}
      >
        <Icon name="close" className="size-3.5" />
      </button>
    </div>
  );
}

/** Tab of a terminal shown in the main area. */
function TermTabButton({ tab, active }: { tab: TermTab; active: boolean }) {
  const button = `grid size-5 place-items-center rounded hover:bg-hover ${active ? "" : "invisible group-hover:visible"}`;
  return (
    <div
      {...termDragProps(tab.id)}
      onClick={() => useApp.setState({ active: termKey(tab.id) })}
      onAuxClick={(e) => e.button === 1 && closeTerminal(tab.id)}
      className={`group flex max-w-60 min-w-0 shrink-0 cursor-pointer items-center gap-1.5 border-r border-line pr-1.5 pl-3 ${
        active ? "bg-app text-fg" : "text-fg-muted hover:bg-hover"
      }`}
    >
      <Icon name={tab.icon ?? "terminal"} className="size-3.5" />
      <span className={`truncate ${tab.exited ? "line-through opacity-60" : ""}`}>{tab.title}</span>
      <button
        className={button}
        title="Move to terminal panel"
        onClick={(e) => {
          e.stopPropagation();
          moveTerminal(tab.id, "panel");
        }}
      >
        <Icon name="moveDown" className="size-3.5" />
      </button>
      <button
        className={button}
        title="Kill terminal (⌘W)"
        onClick={(e) => {
          e.stopPropagation();
          closeTerminal(tab.id);
        }}
      >
        <Icon name="close" className="size-3.5" />
      </button>
    </div>
  );
}

/** One Monaco editor instance; switching tabs swaps models and restores per-file view state. */
function CodeEditor({ path }: { path: string | null }) {
  const host = useRef<HTMLDivElement>(null);
  const editor = useRef<monaco.editor.IStandaloneCodeEditor | null>(null);
  const current = useRef<string | null>(null);
  const dark = useSystemDark();

  useEffect(() => {
    const ed = monaco.editor.create(host.current!, {
      model: null,
      automaticLayout: true,
      fontFamily: '"SF Mono", Menlo, Monaco, monospace',
      fontSize: 13,
      minimap: { enabled: true },
      scrollBeyondLastLine: false,
      renderWhitespace: "selection",
      bracketPairColorization: { enabled: true },
      smoothScrolling: true,
      tabSize: 4,
      detectIndentation: true,
    });
    editor.current = ed;
    const report = () => {
      const pos = ed.getPosition();
      const model = ed.getModel();
      useApp.setState({
        cursor: pos ? { line: pos.lineNumber, col: pos.column } : null,
        language: model?.getLanguageId() ?? "",
      });
    };
    const subs = [ed.onDidChangeCursorPosition(report), ed.onDidChangeModel(report), ed.onDidChangeModelLanguage(report)];
    return () => {
      subs.forEach((s) => s.dispose());
      ed.dispose();
    };
  }, []);

  useEffect(() => {
    monaco.editor.setTheme(monacoTheme(dark));
  }, [dark]);

  useEffect(() => {
    const ed = editor.current;
    if (!ed) return;
    if (current.current) {
      const prev = buffers.get(current.current);
      if (prev) prev.viewState = ed.saveViewState();
    }
    current.current = path;
    const buf = path ? buffers.get(path) : undefined;
    ed.setModel(buf?.model ?? null);
    if (buf?.viewState) ed.restoreViewState(buf.viewState);
    // As after going to a definition in a file that wasn't open.
    const place = path ? buffers.takeReveal(path) : null;
    if (place) {
      ed.setSelection(place);
      ed.revealRangeInCenterIfOutsideViewport(place);
    }
    if (buf) ed.focus();
    if (!buf) useApp.setState({ cursor: null, language: "" });
  }, [path]);

  return <div ref={host} className="absolute inset-0" />;
}

/**
 * The main area with no tabs: the version, what to do next, and in an open folder, a new
 * terminal or what plugins offer.
 */
function EmptyState() {
  const conn = useApp((s) => s.conn);
  const root = useApp((s) => s.root);
  const workspace = useApp(hasWorkspace);
  const info = useAboutInfo();
  const hint = !conn ? "Open a local file or folder, or connect to a host from the sidebar" : !root ? "Open a remote folder" : "Select a file to edit";
  return (
    <div className="absolute inset-0 grid place-items-center bg-app">
      <div className="flex flex-col items-center gap-3 text-fg-muted">
        <div className="flex flex-col items-center gap-1">
          <span className="text-2xl font-light tracking-[0.3em] text-fg/40">MATRIX</span>
          {/* Keeps its line while the version is asked, so nothing below moves. */}
          <span className="text-[12px] select-text">{info ? `Version ${versionLabel(info)}` : "\u00a0"}</span>
        </div>
        <span>{hint}</span>
        {workspace && (
          <div className="mt-2 w-80">
            <NewSessionOptions onPick={(what) => void openInMain(what)} />
          </div>
        )}
        <dl className="mt-2 grid grid-cols-[auto_auto] gap-x-4 gap-y-1 text-[12px]">
          <dt className="text-right font-mono">⌘O</dt>
          <dd>Open local file or folder</dd>
          <dt className="text-right font-mono">⌘S</dt>
          <dd>Save</dd>
          <dt className="text-right font-mono">⌘W</dt>
          <dd>Close tab</dd>
          <dt className="text-right font-mono">⌘B</dt>
          <dd>Toggle sidebar</dd>
          <dt className="text-right font-mono">⌃`</dt>
          <dd>Toggle terminal</dd>
          <dt className="text-right font-mono">⌃⇧`</dt>
          <dd>New terminal</dd>
        </dl>
      </div>
    </div>
  );
}
