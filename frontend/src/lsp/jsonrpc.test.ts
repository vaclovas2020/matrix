import { describe, expect, it, vi } from "vitest";
import { Connection, ErrorCodes, ResponseError, cancelled, isCancelled, type CancellationToken } from "./jsonrpc";

/** A connection whose messages are kept, as JSON. */
function connect(send: (text: string) => Promise<unknown> = async () => {}) {
  const out: Record<string, unknown>[] = [];
  const conn = new Connection(async (text) => {
    out.push(JSON.parse(text));
    await send(text);
  });
  return { conn, out };
}

/** A token that is cancelled by calling cancel. */
function token() {
  const listeners = new Set<() => unknown>();
  const t: CancellationToken & { cancel(): void } = {
    isCancellationRequested: false,
    onCancellationRequested(l) {
      listeners.add(l);
      return { dispose: () => listeners.delete(l) };
    },
    cancel() {
      (t as { isCancellationRequested: boolean }).isCancellationRequested = true;
      for (const l of listeners) l();
    },
  };
  return t;
}

const flush = () => new Promise((r) => setTimeout(r, 0));

describe("requests", () => {
  it("resolves with the answer to its id", async () => {
    const { conn, out } = connect();
    const a = conn.request("one", { x: 1 });
    const b = conn.request("two");
    await flush();
    expect(out).toEqual([
      { jsonrpc: "2.0", id: 1, method: "one", params: { x: 1 } },
      { jsonrpc: "2.0", id: 2, method: "two" },
    ]);
    conn.receive(JSON.stringify({ jsonrpc: "2.0", id: 2, result: "second" }));
    conn.receive(JSON.stringify({ jsonrpc: "2.0", id: 1 }));
    await expect(b).resolves.toBe("second");
    await expect(a).resolves.toBeNull();
  });

  it("fails with the server's error", async () => {
    const { conn } = connect();
    const p = conn.request("x");
    conn.receive(JSON.stringify({ jsonrpc: "2.0", id: 1, error: { code: -32602, message: "bad params", data: 7 } }));
    const e = await p.catch((e: unknown) => e);
    expect(e).toBeInstanceOf(ResponseError);
    expect(e).toMatchObject({ code: -32602, message: "bad params", data: 7 });
  });

  it("counts a request the server cancelled or dropped as cancelled", async () => {
    const { conn } = connect();
    const a = conn.request("x");
    const b = conn.request("y");
    conn.receive(JSON.stringify({ id: 1, error: { code: ErrorCodes.RequestCancelled, message: "" } }));
    conn.receive(JSON.stringify({ id: 2, error: { code: ErrorCodes.ContentModified, message: "" } }));
    expect(isCancelled(await a.catch((e: unknown) => e))).toBe(true);
    expect(isCancelled(await b.catch((e: unknown) => e))).toBe(true);
  });

  it("tells the server when Monaco cancels", async () => {
    const { conn, out } = connect();
    const t = token();
    const p = conn.request("slow", {}, t);
    t.cancel();
    await expect(p).rejects.toThrow("Canceled");
    await flush();
    expect(out[1]).toEqual({ jsonrpc: "2.0", method: "$/cancelRequest", params: { id: 1 } });
    // A late answer changes nothing.
    conn.receive(JSON.stringify({ id: 1, result: 1 }));
    t.cancel();
    expect(out).toHaveLength(2);
  });

  it("doesn't send a request that is already cancelled", async () => {
    const { conn, out } = connect();
    const t = token();
    t.cancel();
    await expect(conn.request("x", {}, t)).rejects.toThrow("Canceled");
    expect(out).toHaveLength(0);
  });

  it("fails when the message can't be sent", async () => {
    const { conn } = connect(async () => {
      throw new Error("not running");
    });
    await expect(conn.request("x")).rejects.toThrow("not running");
    const strings = new Connection(() => Promise.reject("gone"));
    await expect(strings.request("x")).rejects.toThrow("gone");
  });

  it("fails what is waiting when it closes, and everything after", async () => {
    const { conn, out } = connect();
    const p = conn.request("x");
    conn.close(new Error("server stopped"));
    conn.close(new Error("again"));
    await expect(p).rejects.toThrow("server stopped");
    await expect(conn.request("y")).rejects.toThrow("server stopped");
    await conn.notify("z");
    expect(conn.isClosed).toBe(true);
    expect(out).toHaveLength(1);
  });
});

describe("from the server", () => {
  it("passes notifications to their handler", () => {
    const { conn } = connect();
    const handler = vi.fn<(params: unknown) => void>();
    conn.onNotification("textDocument/publishDiagnostics", handler);
    conn.receive(JSON.stringify({ jsonrpc: "2.0", method: "textDocument/publishDiagnostics", params: { uri: "file:///a" } }));
    conn.receive(JSON.stringify({ jsonrpc: "2.0", method: "$/progress", params: {} }));
    expect(handler).toHaveBeenCalledWith({ uri: "file:///a" });
  });

  it("answers requests, and says so for one it doesn't know", async () => {
    const { conn, out } = connect();
    conn.onRequest("workspace/configuration", async () => [{ a: 1 }]);
    conn.onRequest("client/registerCapability", () => undefined);
    conn.onRequest("fails", () => {
      throw new Error("no");
    });
    conn.onRequest("fails oddly", () => {
      throw "odd";
    });
    conn.receive(JSON.stringify({ id: "a", method: "workspace/configuration", params: {} }));
    conn.receive(JSON.stringify({ id: 2, method: "client/registerCapability" }));
    conn.receive(JSON.stringify({ id: 3, method: "fails" }));
    conn.receive(JSON.stringify({ id: 4, method: "fails oddly" }));
    conn.receive(JSON.stringify({ id: 5, method: "unknown/thing" }));
    await flush();
    // In the order the answers are ready.
    expect(out).toHaveLength(5);
    expect(out).toEqual(expect.arrayContaining([
      { jsonrpc: "2.0", id: "a", result: [{ a: 1 }] },
      { jsonrpc: "2.0", id: 2, result: null },
      { jsonrpc: "2.0", id: 3, error: { code: ErrorCodes.InternalError, message: "no" } },
      { jsonrpc: "2.0", id: 4, error: { code: ErrorCodes.InternalError, message: "odd" } },
      { jsonrpc: "2.0", id: 5, error: { code: ErrorCodes.MethodNotFound, message: "Unhandled method unknown/thing" } },
    ]));
  });

  it("leaves out what isn't a message", () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const { conn } = connect();
    conn.receive("{not json");
    conn.receive("null");
    conn.receive(JSON.stringify({ id: "x", result: 1 }));
    conn.receive(JSON.stringify({ id: 99, result: 1 }));
    expect(warn).toHaveBeenCalledOnce();
  });
});

it("makes errors Monaco knows as cancellations", () => {
  expect(cancelled()).toMatchObject({ name: "Canceled", message: "Canceled" });
  expect(isCancelled(new Error("Canceled"))).toBe(false);
  expect(isCancelled("Canceled")).toBe(false);
});
