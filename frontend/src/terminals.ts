// xterm.js instances, kept outside React so they survive re-renders and panel collapse.
// Output from Go arrives as base64 "term:data" events and is routed here by terminal id.
import { Terminal } from "@xterm/xterm";
import { FitAddon } from "@xterm/addon-fit";
import { WebLinksAddon } from "@xterm/addon-web-links";
import { Unicode11Addon } from "@xterm/addon-unicode11";
import { WebglAddon } from "@xterm/addon-webgl";
import { Browser, Events } from "@wailsio/runtime";
import { Term } from "./api";
import { isDark, terminalTheme } from "./theme";

interface Instance {
  term: Terminal;
  fit: FitAddon;
  el: HTMLDivElement;
  onExit: (unexpected: boolean) => void;
  opened: boolean;
  resizeRaf?: number;
  /** Input not yet sent, and whether a send is in progress (see send). */
  pending: string;
  sending: boolean;
}

const instances = new Map<string, Instance>();

Events.On("term:data", (ev) => {
  const inst = instances.get(ev.data.id);
  if (!inst) return;
  const bin = atob(ev.data.data);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  inst.term.write(bytes);
});

Events.On("term:exit", (ev) => {
  const inst = instances.get(ev.data.id);
  if (!inst) return;
  inst.term.write(`\r\n\x1b[90m[process exited${ev.data.error ? `: ${ev.data.error}` : ""}]\x1b[0m\r\n`);
  inst.onExit(ev.data.unexpected);
});

window.matchMedia("(prefers-color-scheme: dark)").addEventListener("change", (e) => {
  for (const inst of instances.values()) inst.term.options.theme = terminalTheme(e.matches);
});

/**
 * Sends input to the shell. Backend calls run concurrently and can overtake each other, so
 * only one is in flight per terminal; input typed meanwhile goes out together in the next one.
 */
async function send(id: string, data: string) {
  const inst = instances.get(id);
  if (!inst) return;
  inst.pending += data;
  if (inst.sending) return;
  inst.sending = true;
  while (inst.pending) {
    const batch = inst.pending;
    inst.pending = "";
    await Term.Write(id, batch).catch(() => {}); // the shell may have exited
  }
  inst.sending = false;
}

/** Creates the xterm instance (not yet attached to the DOM). Returns the initial size. */
export function create(id: string, onExit: Instance["onExit"]) {
  const term = new Terminal({
    allowProposedApi: true,
    cursorBlink: true,
    fontFamily: '"SF Mono", Menlo, Monaco, monospace',
    fontSize: 12.5,
    lineHeight: 1.15,
    scrollback: 10000,
    macOptionClickForcesSelection: true,
    theme: terminalTheme(isDark()),
  });
  const fit = new FitAddon();
  term.loadAddon(fit);
  term.loadAddon(new Unicode11Addon());
  term.unicode.activeVersion = "11";
  term.loadAddon(new WebLinksAddon((_e, uri) => void Browser.OpenURL(uri)));

  term.attachCustomKeyEventHandler((e) => {
    if (e.type !== "keydown") return true;
    // Shift+Enter → ESC+CR, which Claude Code (and most readline-style TUIs) treat as "newline".
    if (e.key === "Enter" && e.shiftKey && !e.metaKey && !e.ctrlKey && !e.altKey) {
      void send(id, "\x1b\r");
      e.preventDefault();
      return false;
    }
    if (e.metaKey && e.key === "k") {
      term.clear();
      return false;
    }
    // Leave other Cmd shortcuts (copy/paste/app shortcuts) to the app.
    if (e.metaKey) return false;
    return true;
  });

  term.onData((data) => void send(id, data));
  term.onBinary((data) => void send(id, data));
  term.onResize(({ cols, rows }) => void Term.Resize(id, cols, rows).catch(() => {}));

  const el = document.createElement("div");
  el.className = "h-full w-full";
  instances.set(id, { term, fit, el, onExit, opened: false, pending: "", sending: false });
  return { cols: term.cols, rows: term.rows };
}

/** Moves the terminal's element into `container` (opening xterm on first attach). */
export function attach(id: string, container: HTMLElement) {
  const inst = instances.get(id);
  if (!inst) return () => {};
  container.appendChild(inst.el);
  if (!inst.opened) {
    inst.term.open(inst.el);
    inst.opened = true;
    try {
      const webgl = new WebglAddon();
      webgl.onContextLoss(() => webgl.dispose());
      inst.term.loadAddon(webgl);
    } catch {
      // DOM renderer fallback
    }
  }
  const ro = new ResizeObserver(() => fitSoon(id));
  ro.observe(container);
  fitSoon(id);
  return () => {
    ro.disconnect();
    if (inst.el.parentElement === container) container.removeChild(inst.el);
  };
}

export function fitSoon(id: string) {
  const inst = instances.get(id);
  if (!inst) return;
  if (inst.resizeRaf) cancelAnimationFrame(inst.resizeRaf);
  inst.resizeRaf = requestAnimationFrame(() => {
    inst.resizeRaf = undefined;
    if (inst.el.offsetWidth > 0 && inst.el.offsetHeight > 0) inst.fit.fit();
  });
}

/**
 * Call once the shell has started. It started at the size create() returned, and resizes
 * made while it was starting were dropped, as it didn't exist yet (opening an SSH channel
 * takes a while, during which the tab gets laid out), so it's told the size the terminal has
 * now.
 */
export function started(id: string) {
  const inst = instances.get(id);
  if (inst) void Term.Resize(id, inst.term.cols, inst.term.rows).catch(() => {});
}

export function focus(id: string) {
  instances.get(id)?.term.focus();
}

export function hasFocus(id: string) {
  return instances.get(id)?.el.contains(document.activeElement) ?? false;
}

export function writeln(id: string, text: string) {
  instances.get(id)?.term.writeln(text);
}

export function dispose(id: string) {
  const inst = instances.get(id);
  if (!inst) return;
  instances.delete(id);
  inst.term.dispose();
  inst.el.remove();
}
