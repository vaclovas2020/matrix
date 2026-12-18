// A language server for tests: it stands in for the Go side (the LSP bindings) and answers
// requests with handlers the test gives. Messages go through the same events as in the app.
import { vi } from "vitest";
import { LSP } from "../api";
import { emit } from "./wails-runtime";

/** A message the client sent, and the server process it went to. */
export interface Sent {
  proc: string;
  id?: number | string;
  method?: string;
  params?: any;
  result?: unknown;
  error?: unknown;
}

/** What a server that offers every feature says it can do. */
export const fullCapabilities = {
  textDocumentSync: { openClose: true, change: 2, save: { includeText: false } },
  completionProvider: { triggerCharacters: ["."], resolveProvider: true },
  hoverProvider: true,
  signatureHelpProvider: { triggerCharacters: ["("], retriggerCharacters: [","] },
  definitionProvider: true,
  documentFormattingProvider: true,
  documentSymbolProvider: true,
};

export type Handlers = Record<string, (params: any) => unknown>;

export const flush = () => new Promise((r) => setTimeout(r, 0));

/** Takes the place of the LSP bindings. handlers answer requests by method. */
export function fakeServer(handlers: Handlers = {}) {
  const sent: Sent[] = [];
  const started: { id: string; connId: string; root: string; command: string; args: string[] | null; paths: string[] | null }[] = [];
  const all: Handlers = { initialize: () => ({ capabilities: fullCapabilities }), shutdown: () => null, ...handlers };
  vi.mocked(LSP.Start).mockImplementation((async (opts: (typeof started)[number]) => {
    started.push(opts);
  }) as unknown as typeof LSP.Start);
  vi.mocked(LSP.Send).mockImplementation((async (proc: string, text: string) => {
    const msg = JSON.parse(text);
    sent.push({ proc, ...msg });
    if (msg.method && msg.id !== undefined) {
      const handler = all[msg.method];
      if (!handler) return;
      // Sending is done once Go has the message; the answer comes later. A handler that
      // fails is a message that couldn't be sent.
      const result = handler(msg.params);
      if (result instanceof Promise) await Promise.race([result, Promise.resolve()]);
      void Promise.resolve(result).then(
        (r) => setTimeout(() => void emit("lsp:message", { id: proc, message: JSON.stringify({ jsonrpc: "2.0", id: msg.id, result: r ?? null }) })),
        () => {},
      );
    }
  }) as unknown as typeof LSP.Send);
  const procs = () => started.map((s) => s.id);
  const last = () => procs()[procs().length - 1];
  return {
    sent,
    started,
    /** The ids of the server processes started, in order. */
    procs,
    /** The id of the process started last. */
    last,
    /** The notifications or requests sent with a method. */
    calls: (method: string) => sent.filter((m) => m.method === method),
    /** The server sends a notification. */
    notify: (method: string, params: unknown, proc = last()) => emit("lsp:message", { id: proc, message: JSON.stringify({ jsonrpc: "2.0", method, params }) }),
    /** The server asks the client; resolves to the answer. */
    async ask(method: string, params: unknown, id: number | string = "s1", proc = last()) {
      await emit("lsp:message", { id: proc, message: JSON.stringify({ jsonrpc: "2.0", id, method, params }) });
      await flush();
      return sent.find((m) => m.id === id && !m.method);
    },
    /** The server process ends. */
    exit: (code = 0, stderr = "", proc = last()) => emit("lsp:exit", { id: proc, code, stderr, error: code ? `exit status ${code}` : "" }),
  };
}
