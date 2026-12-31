import { beforeEach, describe, expect, it, vi } from "vitest";
import { Shell, Term } from "../../api";
import { useApp } from "../../store";
import * as terminals from "../../terminals";
import { remote, target, termTab } from "../../test/fixtures";
import { retry } from "../agents/cli";
import { createAPI } from "../api";
import { INSTALL_COMMAND, grok } from "./sessions";

vi.mock("../../buffers");
vi.mock("../../terminals");

const state = useApp.getState;
const api = createAPI("grok", []);
const id = (n: number) => `61f59380-dde2-4491-8632-${String(n).padStart(12, "0")}`;

// A Grok with sessions, that answers as the real one (2.0.31) does.
/** Its sessions, last used first. */
let sessions: { sessionId: string; title?: string; updatedAt?: string }[];
/** The most it lists at once. */
let window: number;
/** What it says about those it can't remove, by id. */
let refuse: Record<string, string>;
/** What finding it prints; null when it isn't there. */
let path: string | null;
/** Called before each removal. */
let onRemove: () => void;
/** Runs the SQL on the database of its sidebar. */
const cleared = vi.fn<(sql: string) => { code: number; stdout: string; stderr: string }>();

const OPEN = (sid: string) => `Error: Session '${sid}' is open in another grok. Quit that grok, then delete it here. `;
const ok = (stdout: string) => ({ code: 0, stdout, stderr: "" });

function run(args: string[], stdin: string) {
  if (args[1].includes("command -v")) return path ? ok(path) : { code: 1, stdout: "", stderr: "" };
  if (args[1].includes("agent --no-leader stdio")) {
    const [init, list] = stdin
      .trim()
      .split("\n")
      .map((l) => JSON.parse(l) as { jsonrpc: string; id: string; method: string; params: { cwd: string } });
    expect([init.method, list.method, list.params.cwd, list.jsonrpc]).toEqual(["initialize", "session/list", "/repo", "2.0"]);
    return ok(
      [
        JSON.stringify({ jsonrpc: "2.0", id: init.id, result: { protocolVersion: 1 } }),
        JSON.stringify({ jsonrpc: "2.0", id: list.id, result: { sessions: sessions.slice(0, window) } }),
        "exit:0",
      ].join("\n"),
    );
  }
  if (args[1].includes("workspace.db")) return cleared(args[3]);
  expect(args[1]).toContain('"$agent" sessions delete "$id"');
  onRemove();
  return ok(
    args
      .slice(4)
      .map((sid) => {
        if (refuse[sid]) return refuse[sid];
        sessions = sessions.filter((s) => s.sessionId !== sid);
        return "ok";
      })
      .join("\n"),
  );
}

async function pick(button: string | null) {
  const dialog = await vi.waitUntil(() => state().dialog);
  if (dialog.kind === "confirm") dialog.resolve(button);
}

beforeEach(() => {
  vi.resetAllMocks();
  grok.forget();
  retry.ms = 0;
  sessions = [{ sessionId: id(1), title: "Fix the build", updatedAt: "2026-12-31T16:24:30.500+00:00" }, { sessionId: id(2) }];
  window = 100;
  refuse = {};
  path = "grok";
  onRemove = () => {};
  cleared.mockReturnValue(ok(""));
  vi.mocked(Term.Close).mockResolvedValue(undefined);
  vi.mocked(Term.Open).mockResolvedValue(undefined);
  vi.mocked(terminals.create).mockReturnValue({ cols: 80, rows: 24 });
  vi.mocked(Shell.Run).mockImplementation((async (_conn: string, o: { args: string[]; stdin: string }) => run(o.args, o.stdin)) as unknown as typeof Shell.Run);
  useApp.setState({ ...useApp.getInitialState(), conn: remote, target, root: "/repo" }, true);
});

describe("running Grok", () => {
  it("opens it, and resumes a session", async () => {
    await grok.open(api);
    await grok.resume(api, { id: id(1), title: "Fix the build" });
    expect(vi.mocked(Term.Open).mock.calls.map(([o]) => o.command)).toEqual(["grok", `grok --resume ${id(1)}`]);
    expect(state().terms).toMatchObject([
      { title: "grok", place: "panel", tag: "grok" },
      { title: "Fix the build", place: "editor", session: id(1) },
    ]);
  });

  it("offers to install it when it's missing", async () => {
    path = null;
    const opening = grok.open(api, "editor");
    expect(await vi.waitUntil(() => state().dialog)).toMatchObject({ title: "Grok isn't installed", detail: INSTALL_COMMAND });
    await pick("install");
    await opening;
    expect(Term.Open).toHaveBeenCalledWith(expect.objectContaining({ command: `${INSTALL_COMMAND} && "$HOME/.local/bin/grok"` }));
  });
});

describe("listing sessions", () => {
  const list = () => grok.list(api, "c1", "/repo");

  it("asks Grok for those of the folder", async () => {
    expect(await list()).toEqual([
      { id: id(1), title: "Fix the build", mtime: Date.UTC(2026, 11, 31, 16, 24, 30, 500) / 1000 },
      { id: id(2), title: "Untitled session", mtime: 0 },
    ]);
  });

  it("shows the most recent ones, and leaves out ids that aren't safe in a command", async () => {
    sessions = ["--force", "a;b", "$(x)", ""].map((sessionId) => ({ sessionId }));
    expect(await list()).toEqual([]);
    sessions = Array.from({ length: 60 }, (_, i) => ({ sessionId: id(i) }));
    expect((await list())?.map((s) => s.id)).toEqual(sessions.slice(0, 50).map((s) => s.sessionId));
  });

  it("tells when Grok isn't installed", async () => {
    path = null;
    expect(await list()).toBeNull();
  });

  it.each([
    ['{"id":"matrix-0","error":{"code":-32601,"message":"Method not found"}}\nexit:0', "", "Update it with “grok update”"],
    ['{"id":"matrix-0","error":{"code":-32603,"message":"Error: disk full"}}\nexit:0', "", /^disk full$/],
    ["exit:1", "warning\nno config", "no config"],
  ])("fails with what Grok says: %j", async (stdout, stderr, message) => {
    vi.mocked(Shell.Run).mockResolvedValueOnce(ok("/old/grok")).mockResolvedValueOnce({ code: 0, stdout, stderr });
    await expect(list()).rejects.toThrow(message);
    // It is looked for again, as it may have moved.
    expect(await grok.find(api)).toBe("grok");
  });
});

describe("removing sessions", () => {
  const remove = async () => {
    const removing = grok.remove(api, { id: id(1), title: "t" });
    await pick("remove");
    return removing;
  };
  const removeAll = async () => {
    const removing = grok.removeAll(api);
    await pick("remove");
    return removing;
  };

  it("removes one, closing its tab first", async () => {
    useApp.setState({ terms: [termTab("t1", { session: id(1), tag: "grok" }), termTab("t2")] });
    expect(await remove()).toBe(true);
    expect(Term.Close).toHaveBeenCalledExactlyOnceWith("t1");
    expect(sessions.map((s) => s.sessionId)).toEqual([id(2)]);
  });

  it("waits for the Grok of a closed tab to end, but not forever", async () => {
    let tries = 0;
    refuse = { [id(1)]: OPEN(id(1)) };
    onRemove = () => {
      if (++tries === 3) refuse = {};
    };
    expect(await remove()).toBe(true);

    refuse = { [id(1)]: OPEN(id(1)) };
    expect(await remove()).toBe(false);
    expect(tries).toBe(3 + retry.times + 1);
    expect(state().toast).toMatchObject({ text: "Cannot remove the session: Grok is still running it.", error: true });
  });

  it("removes all, also those Grok lists only once others are gone", async () => {
    window = 30;
    sessions = Array.from({ length: 70 }, (_, i) => ({ sessionId: id(i) }));
    expect(await removeAll()).toBe(true);
    expect(sessions).toEqual([]);
    expect(state().toast?.text).toBe("Removed 70 Grok sessions.");
  });

  it("removes what it can, and says why some are left", async () => {
    refuse = { [id(1)]: "Error: read-only " };
    expect(await removeAll()).toBe(true);
    expect(sessions.map((s) => s.sessionId)).toEqual([id(1)]);
    expect(state().toast).toMatchObject({ text: "Cannot remove all sessions: read-only", error: true });
  });

  it("takes only the deleted ones off the list in Grok's sidebar", async () => {
    refuse = { [id(1)]: "Error: read-only " };
    await removeAll();
    expect(cleared).toHaveBeenCalledOnce();
    const [sql] = cleared.mock.calls[0];
    expect(sql).toContain(`DELETE FROM members WHERE kind = 'build' AND session_id IN ('${id(2)}')`);
    expect(sql).not.toContain(id(1));
  });

  it("counts a session as removed also when Grok's sidebar can't be changed", async () => {
    cleared.mockReturnValueOnce({ code: 127, stdout: "", stderr: "sqlite3: not found" });
    expect(await remove()).toBe(true);
    sessions = [{ sessionId: id(1) }];
    cleared.mockImplementationOnce(() => {
      throw new Error("sh took too long and was stopped");
    });
    expect(await remove()).toBe(true);
    expect(state().toast).toBeNull();
  });

  it("fails without Grok", async () => {
    path = null;
    expect(await remove()).toBe(false);
    expect(state().toast?.text).toContain("Grok isn't installed on me@box.");
  });
});
