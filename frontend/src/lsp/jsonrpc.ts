// JSON-RPC 2.0 over the messages Go passes to and from a language server: requests and their
// answers, notifications, cancelling, and the requests a server sends to the client.

/** Monaco's cancellation token, which providers are handed. */
export interface CancellationToken {
  readonly isCancellationRequested: boolean;
  onCancellationRequested(listener: () => unknown): { dispose(): void };
}

/** An error a server answered with. */
export class ResponseError extends Error {
  constructor(
    readonly code: number,
    message: string,
    readonly data?: unknown,
  ) {
    super(message);
    this.name = "ResponseError";
  }
}

/** Error codes of the protocol. */
export const ErrorCodes = {
  MethodNotFound: -32601,
  InternalError: -32603,
  RequestCancelled: -32800,
  ContentModified: -32801,
  ServerCancelled: -32802,
} as const;

/**
 * The error a cancelled request fails with. Monaco knows it by its name and message, and
 * leaves it out of the console.
 */
export function cancelled(): Error {
  const e = new Error("Canceled");
  e.name = "Canceled";
  return e;
}

export const isCancelled = (e: unknown) => e instanceof Error && e.name === "Canceled";

type Handler = (params: unknown) => unknown;

interface Pending {
  resolve(result: unknown): void;
  reject(error: Error): void;
  method: string;
}

interface Message {
  jsonrpc?: string;
  id?: number | string | null;
  method?: string;
  params?: unknown;
  result?: unknown;
  error?: { code: number; message: string; data?: unknown };
}

/** One connection to one server. send passes a message's JSON text on to the server. */
export class Connection {
  private nextId = 1;
  private pending = new Map<number, Pending>();
  private requestHandlers = new Map<string, Handler>();
  private notificationHandlers = new Map<string, Handler>();
  private closed: Error | null = null;

  constructor(private send: (text: string) => Promise<unknown>) {}

  /** Sends a request; resolves to its result. A cancelled token cancels it on the server too. */
  request<R = unknown>(method: string, params?: unknown, token?: CancellationToken): Promise<R> {
    if (this.closed) return Promise.reject(this.closed);
    if (token?.isCancellationRequested) return Promise.reject(cancelled());
    const id = this.nextId++;
    return new Promise<R>((resolve, reject) => {
      const sub = token?.onCancellationRequested(() => {
        if (!this.pending.delete(id)) return;
        void this.notify("$/cancelRequest", { id });
        reject(cancelled());
      });
      const done = () => sub?.dispose();
      this.pending.set(id, {
        method,
        resolve: (r) => {
          done();
          resolve(r as R);
        },
        reject: (e) => {
          done();
          reject(e);
        },
      });
      this.write({ jsonrpc: "2.0", id, method, params }).catch((e: unknown) => {
        if (this.pending.delete(id)) {
          done();
          reject(e instanceof Error ? e : new Error(String(e)));
        }
      });
    });
  }

  /** Sends a notification, which has no answer. */
  async notify(method: string, params?: unknown): Promise<void> {
    if (this.closed) return;
    await this.write({ jsonrpc: "2.0", method, params }).catch(() => {});
  }

  /** Answers requests the server sends, such as workspace/configuration. */
  onRequest(method: string, handler: Handler) {
    this.requestHandlers.set(method, handler);
  }

  /** Handles notifications the server sends, such as textDocument/publishDiagnostics. */
  onNotification(method: string, handler: Handler) {
    this.notificationHandlers.set(method, handler);
  }

  /** Takes in a message from the server: its JSON text. */
  receive(text: string) {
    let msg: Message;
    try {
      msg = JSON.parse(text) as Message;
    } catch {
      console.warn("A language server sent a message that isn't JSON:", text.slice(0, 200));
      return;
    }
    if (!msg || typeof msg !== "object") return;
    if (typeof msg.method === "string") {
      if (msg.id !== undefined && msg.id !== null) void this.answer(msg.id, msg.method, msg.params);
      else this.notificationHandlers.get(msg.method)?.(msg.params);
      return;
    }
    if (typeof msg.id !== "number") return;
    const p = this.pending.get(msg.id);
    if (!p) return; // cancelled meanwhile
    this.pending.delete(msg.id);
    if (msg.error) {
      const { code, message, data } = msg.error;
      // A request the server dropped, as the document changed meanwhile, counts as cancelled.
      if (code === ErrorCodes.RequestCancelled || code === ErrorCodes.ContentModified) p.reject(cancelled());
      else p.reject(new ResponseError(code, message, data));
    } else p.resolve(msg.result ?? null);
  }

  /** Fails every request still waiting, and every one made from now on. */
  close(reason: Error) {
    if (this.closed) return;
    this.closed = reason;
    const pending = [...this.pending.values()];
    this.pending.clear();
    for (const p of pending) p.reject(reason);
  }

  get isClosed() {
    return this.closed !== null;
  }

  private async answer(id: number | string, method: string, params: unknown) {
    const handler = this.requestHandlers.get(method);
    let reply: Message;
    if (!handler) reply = { jsonrpc: "2.0", id, error: { code: ErrorCodes.MethodNotFound, message: `Unhandled method ${method}` } };
    else {
      try {
        reply = { jsonrpc: "2.0", id, result: (await handler(params)) ?? null };
      } catch (e) {
        reply = { jsonrpc: "2.0", id, error: { code: ErrorCodes.InternalError, message: e instanceof Error ? e.message : String(e) } };
      }
    }
    if (!this.closed) await this.write(reply).catch(() => {});
  }

  private write(msg: Message) {
    return this.send(JSON.stringify(msg));
  }
}
