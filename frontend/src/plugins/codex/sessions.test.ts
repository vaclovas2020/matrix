import { beforeEach, describe, expect, it, vi } from "vitest";
import { Shell, Term } from "../../api";
import { useApp } from "../../store";
import * as terminals from "../../terminals";
import { remote, target, termTab } from "../../test/fixtures";
import { createAPI } from "../api";
import { INSTALL_COMMAND, codex, retry } from "./sessions";

vi.mock("../../buffers");
vi.mock("../../terminals");

const state = useApp.getState;
const api = createAPI("codex", []);
const id = (n: number) => `019b6000-0000-7000-8000-${String(n).padStart(12, "0")}`;
const thread = (n: number, more = {}) => ({ id: id(n), name: null, preview: `Prompt ${n}`, updatedAt: 1000 + n, ...more });

interface Call {
  id: string;
  method: string;
  params: Record<string, unknown>;
}
/** What the server answers a call: its result, or an Error. */
let answer: (c: Call) => unknown;
/** The calls made, without the introduction. */
let calls: Call[];
/** What finding Codex prints; null when it isn't there. */
let path: string | null;

async function pick(button: string | null) {
  const dialog = await vi.waitUntil(() => state().dialog);
  if (dialog.kind === "confirm") dialog.resolve(button);
}

beforeEach(() => {
  vi.resetAllMocks();
  codex.forget();
  retry.ms = 0;
  calls = [];
  path = "codex";
  answer = () => ({});
  vi.mocked(Term.Close).mockResolvedValue(undefined);
  vi.mocked(Term.Open).mockResolvedValue(undefined);
  vi.mocked(terminals.create).mockReturnValue({ cols: 80, rows: 24 });
  vi.mocked(Shell.Run).mockImplementation((async (_conn: string, { args, stdin }: { args: string[]; stdin: string }) => {
    if (!args[1].includes("app-server")) return { code: path ? 0 : 1, stdout: path ?? "", stderr: "" };
    const made = stdin
      .trim()
      .split("\n")
      .map((l) => JSON.parse(l) as Call)
      .slice(2);
    calls.push(...made);
    const lines = made.map((c) => {
      const result = answer(c);
      return JSON.stringify(result instanceof Error ? { id: c.id, error: { message: result.message } } : { id: c.id, result });
    });
    return { code: 0, stdout: [...lines, "exit:0"].join("\n"), stderr: "" };
  }) as unknown as typeof Shell.Run);
  useApp.setState({ ...useApp.getInitialState(), conn: remote, target, root: "/repo" }, true);
});

describe("running Codex", () => {
  it("opens it in the panel, or the main area", async () => {
    await codex.open(api);
    await codex.open(api, "editor");
    expect(state().terms).toMatchObject([
      { title: "codex", place: "panel", tag: "codex" },
      { title: "codex", place: "editor", tag: "codex" },
    ]);
    expect(Term.Open).toHaveBeenCalledWith(expect.objectContaining({ command: "codex", cwd: "/repo", kind: "remote" }));
  });

  it("resumes a session, by its path when Codex isn't on PATH", async () => {
    path = "/home/me/.nvm/versions/node/v24.0.0/bin/codex";
    await codex.resume(api, { id: id(1), title: "Fix the build" });
    expect(Term.Open).toHaveBeenCalledWith(expect.objectContaining({ command: `'${path}' resume ${id(1)}` }));
    expect(state().terms[0]).toMatchObject({ title: "Fix the build", session: id(1), place: "editor" });
  });

  it("offers to install it when it's missing", async () => {
    path = null;
    const opening = codex.open(api, "editor");
    expect(await vi.waitUntil(() => state().dialog)).toMatchObject({ title: "Codex isn't installed", detail: INSTALL_COMMAND });
    await pick("install");
    await opening;
    expect(Term.Open).toHaveBeenCalledWith(expect.objectContaining({ command: `${INSTALL_COMMAND} && "$HOME/.local/bin/codex"` }));
  });
});

describe("listing sessions", () => {
  const list = () => codex.list(api, "c1", "/repo");

  it("asks for the folder's sessions of every provider, last used first", async () => {
    answer = () => ({ data: [thread(2), thread(1)], nextCursor: "more" });
    expect(await list()).toEqual([
      { id: id(2), title: "Prompt 2", mtime: 1002 },
      { id: id(1), title: "Prompt 1", mtime: 1001 },
    ]);
    expect(calls).toMatchObject([{ method: "thread/list", params: { cwd: "/repo", sortKey: "updated_at", modelProviders: [], limit: 50 } }]);
  });

  it("titles them by name, else by the first prompt, on one line", async () => {
    answer = () => ({
      data: [thread(1, { name: "Named" }), thread(2, { preview: " Fix\n  the build " }), thread(3, { preview: "é".repeat(300) }), thread(4, { preview: "" })],
    });
    expect((await list())?.map((s) => s.title)).toEqual(["Named", "Fix the build", `${"é".repeat(199)}…`, "Untitled session"]);
  });

  it("leaves out ids that aren't safe in a command", async () => {
    answer = () => ({ data: [thread(1, { id: "x; rm -rf ~" }), thread(2)] });
    expect((await list())?.map((s) => s.id)).toEqual([id(2)]);
  });

  it("tells when Codex isn't installed", async () => {
    path = null;
    expect(await list()).toBeNull();
  });

  it("fails with Codex's error", async () => {
    answer = () => new Error("state db is broken");
    await expect(list()).rejects.toThrow("state db is broken");
  });

  it("looks for Codex again after it couldn't run", async () => {
    vi.mocked(Shell.Run).mockResolvedValueOnce({ code: 0, stdout: "/old/codex", stderr: "" }).mockResolvedValueOnce({ code: 0, stdout: "exit:127", stderr: "not found" });
    await expect(list()).rejects.toThrow("not found");
    path = null;
    expect(await list()).toBeNull();
  });
});

describe("removing sessions", () => {
  const remove = async () => {
    const removing = codex.remove(api, { id: id(1), title: "Fix" });
    await pick("remove");
    return removing;
  };
  const removeAll = async () => {
    const removing = codex.removeAll(api);
    await pick("remove");
    return removing;
  };

  it("deletes one, closing its tab first", async () => {
    useApp.setState({ terms: [termTab("t1", { session: id(1), tag: "codex" }), termTab("t2", { tag: "claude" })] });
    expect(await remove()).toBe(true);
    expect(Term.Close).toHaveBeenCalledWith("t1");
    expect(calls).toMatchObject([{ method: "thread/delete", params: { threadId: id(1) } }]);
    expect(state().terms.map((t) => t.id)).toEqual(["t2"]);
  });

  it("waits for the Codex of a closed tab to end", async () => {
    let busy = 3;
    answer = () => (busy-- > 0 ? new Error(`thread ${id(1)} already has an active writer`) : {});
    expect(await remove()).toBe(true);
    expect(calls).toHaveLength(4);
  });

  it("gives up on one that keeps running", async () => {
    answer = () => new Error(`thread ${id(1)} already has an active writer`);
    expect(await remove()).toBe(false);
    expect(calls).toHaveLength(retry.times + 1);
    expect(state().toast).toMatchObject({ text: "Cannot remove the session: Codex is still running it.", error: true });
  });

  it("takes one that is already gone as removed, and says what else failed", async () => {
    answer = () => new Error(`no rollout found for thread id ${id(1)}`);
    expect(await remove()).toBe(true);
    answer = () => new Error("read-only");
    expect(await remove()).toBe(false);
    expect(state().toast?.text).toContain("read-only");
    path = null;
    codex.forget();
    expect(await remove()).toBe(false);
    expect(state().toast?.text).toContain("Codex isn't installed on me@box.");
  });

  it("deletes all of the folder's, page by page", async () => {
    answer = (c) => {
      if (c.method === "thread/delete") return {};
      return c.params.cursor ? { data: [thread(3)], nextCursor: null } : { data: [thread(1), thread(2)], nextCursor: "p2" };
    };
    expect(await removeAll()).toBe(true);
    expect(calls.filter((c) => c.method === "thread/list").map((c) => c.params.cursor)).toEqual([null, "p2"]);
    expect(calls.filter((c) => c.method === "thread/delete").map((c) => c.params.threadId)).toEqual([id(1), id(2), id(3)]);
    expect(state().toast?.text).toBe("Removed 3 Codex sessions.");
  });

  it("deletes one that others were forked from after those", async () => {
    const gone = new Set<unknown>();
    answer = (c) => {
      if (c.method === "thread/list") return { data: [thread(1), thread(2)] };
      if (c.params.threadId === id(1) && !gone.has(id(2))) return new Error("forked history still references it");
      gone.add(c.params.threadId);
      return {};
    };
    await removeAll();
    expect(state().toast?.text).toBe("Removed 2 Codex sessions.");
  });

  it("says why some are still there", async () => {
    answer = (c) => (c.method === "thread/list" ? { data: [thread(1), thread(2)] } : c.params.threadId === id(1) ? new Error("read-only") : {});
    expect(await removeAll()).toBe(true);
    expect(state().toast).toMatchObject({ text: "Cannot remove all sessions: read-only", error: true });
  });
});
