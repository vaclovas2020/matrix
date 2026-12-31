// Window chrome: title bar, status bar, modal dialogs and toasts.
import { useEffect, useRef, useState } from "react";
import { useAutoSync, useGitRefresh } from "../git";
import { LanguageStatus } from "../lsp/LanguageStatus";
import { useMcpRefresh } from "../mcp";
import { PluginButton } from "../plugins/PluginButton";
import { useContributions } from "../plugins/registry";
import { isLocal, setAutoSave, toggleTerminal, useApp } from "../store";
import { windowTitle } from "../title";
import { restartToUpdate } from "../updates";
import { BranchPicker, FetchButton, PullButton, PushButton } from "./BranchPicker";
import { Button, Icon, inputClass } from "./ui";

export function TitleBar() {
  const title = useApp(windowTitle);
  return (
    // As tall as the window's compact toolbar (titleBarHeight in main.go), so the window buttons are centred in it.
    <div className="drag-region flex h-[40px] shrink-0 items-center justify-center border-b border-line bg-titlebar pl-20 text-[12px] text-fg-muted">
      <span className="truncate">{title}</span>
    </div>
  );
}

export function StatusBar() {
  const conn = useApp((s) => s.conn);
  const root = useApp((s) => s.root);
  const cursor = useApp((s) => s.cursor);
  const language = useApp((s) => s.language);
  const terminalOpen = useApp((s) => s.terminalOpen);
  const update = useApp((s) => s.update);
  const autoSave = useApp((s) => s.autoSave);
  const items = useContributions((s) => s.statusItems);
  const lost = !conn && !!root;
  useGitRefresh();
  useAutoSync();
  useMcpRefresh();
  return (
    // Wide side padding keeps the first and last items clear of the window's rounded bottom corners on macOS.
    <div className={`flex h-[22px] shrink-0 items-center gap-3 px-5 text-[12px] text-white ${lost ? "bg-danger" : "bg-status"}`}>
      <span className="flex items-center gap-1">
        <Icon name={isLocal(conn) ? "folder" : "server"} className="size-3.5" />
        {conn ? conn.label : lost ? "Disconnected" : "Not connected"}
      </span>
      <div className="flex min-w-0 items-center gap-1">
        <BranchPicker />
        <FetchButton />
        <PullButton />
        <PushButton />
      </div>
      <span className="flex-1" />
      {update.ready && (
        <button
          className="flex items-center gap-1 rounded bg-white/20 px-1.5 font-medium hover:bg-white/30"
          onClick={() => void restartToUpdate()}
          title={`Matrix ${update.ready} has been downloaded. Restart to start using it.`}
        >
          <Icon name="refresh" className="size-3.5" />
          Restart to update
        </button>
      )}
      <LanguageStatus />
      {cursor && (
        <span>
          Ln {cursor.line}, Col {cursor.col}
        </span>
      )}
      {language && <span className="capitalize">{language}</span>}
      <button
        className={`flex items-center gap-1 hover:opacity-80 ${autoSave ? "" : "opacity-60"}`}
        onClick={() => setAutoSave(!autoSave)}
        aria-pressed={autoSave}
        title={autoSave ? "Auto Save is on: edited files are saved a second after you stop typing" : "Auto Save is off: save with ⌘S"}
      >
        <Icon name="save" className="size-3.5" />
        {autoSave ? "Auto Save: On" : "Auto Save: Off"}
      </button>
      {items.map((item) => (
        // In a narrow window the icons stand for the labels, or the bar's text would wrap.
        <PluginButton
          key={item.id}
          item={item}
          className="flex items-center gap-1 hover:opacity-80"
          iconClass="size-3.5"
          labelClass="max-[1000px]:sr-only"
          plainIcon
        />
      ))}
      <button className="flex items-center gap-1 hover:opacity-80" onClick={() => toggleTerminal()} title="Toggle terminal (⌃`)">
        <Icon name="terminal" className="size-3.5" />
        {terminalOpen ? "Hide terminal" : "Terminal"}
      </button>
    </div>
  );
}

export function Dialogs() {
  const dialog = useApp((s) => s.dialog);
  const [value, setValue] = useState("");
  const [checked, setChecked] = useState(false);
  const inputRef = useRef<HTMLInputElement>(null);

  // A new prompt starts with its initial text, set during render so the first frame shows it.
  const [shown, setShown] = useState(dialog);
  // Counts the dialogs, so one that waited for another starts afresh, with its own button focused.
  const [turn, setTurn] = useState(0);
  if (dialog !== shown) {
    setShown(dialog);
    setTurn(turn + 1);
    if (dialog?.kind === "prompt") {
      setValue(dialog.initial);
      setChecked(!!dialog.option?.checked);
    }
  }

  useEffect(() => {
    if (dialog?.kind === "prompt") {
      requestAnimationFrame(() => {
        const el = inputRef.current;
        if (!el) return;
        el.focus();
        // Select the name without its extension, like Finder.
        const dot = dialog.initial.lastIndexOf(".");
        el.setSelectionRange(0, dot > 0 ? dot : dialog.initial.length);
      });
    }
  }, [dialog]);

  useEffect(() => {
    if (!dialog) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        dialog.resolve(null);
      }
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [dialog]);

  if (!dialog) return null;

  return (
    <div className="fixed inset-0 z-[100] flex items-start justify-center bg-black/30 pt-[12vh]" onMouseDown={() => dialog.resolve(null)}>
      <div key={turn} className="w-[440px] max-w-[90vw] rounded-lg bg-panel p-4 shadow-2xl ring-1 ring-line" onMouseDown={(e) => e.stopPropagation()}>
        <h2 className="mb-2 font-semibold text-fg">{dialog.title}</h2>
        {dialog.kind === "prompt" ? (
          <form
            onSubmit={(e) => {
              e.preventDefault();
              dialog.resolve(value, checked);
            }}
          >
            {dialog.label && <p className="mb-2 truncate text-[12px] text-fg-muted" title={dialog.label}>{dialog.label}</p>}
            <input
              ref={inputRef}
              className={inputClass}
              type={dialog.secret ? "password" : "text"}
              value={value}
              onChange={(e) => setValue(e.target.value)}
              spellCheck={false}
              autoCapitalize="off"
              autoCorrect="off"
            />
            {dialog.option && (
              <label className="mt-3 flex items-center gap-2 text-fg select-none">
                <input type="checkbox" checked={checked} onChange={(e) => setChecked(e.target.checked)} />
                {dialog.option.label}
              </label>
            )}
            <div className="mt-4 flex justify-end gap-2">
              <Button onClick={() => dialog.resolve(null)}>Cancel</Button>
              <Button type="submit" variant="primary">
                OK
              </Button>
            </div>
          </form>
        ) : (
          <>
            <p className="text-fg">{dialog.message}</p>
            {dialog.detail && (
              <pre className="mt-2 max-h-40 overflow-auto rounded bg-app p-2 font-mono text-[11px] whitespace-pre-wrap text-fg-muted select-text">
                {dialog.detail}
              </pre>
            )}
            <div className="mt-4 flex justify-end gap-2">
              {dialog.buttons.map((b) => (
                <Button
                  key={b.id}
                  autoFocus={b.primary}
                  variant={b.danger ? "danger" : b.primary ? "primary" : "secondary"}
                  onClick={() => dialog.resolve(b.id)}
                >
                  {b.label}
                </Button>
              ))}
            </div>
          </>
        )}
      </div>
    </div>
  );
}

export function Toast() {
  const toast = useApp((s) => s.toast);
  if (!toast) return null;
  return (
    <div
      key={toast.id}
      className={`fixed right-4 bottom-8 z-[110] max-w-md rounded-md px-3 py-2 text-[12px] shadow-xl ring-1 select-text ${
        toast.error ? "bg-panel-2 text-danger ring-danger/50" : "bg-panel-2 text-fg ring-line"
      }`}
      onClick={() => useApp.setState({ toast: null })}
    >
      {toast.text}
    </div>
  );
}
