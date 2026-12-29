import { beforeEach, describe, expect, it, vi } from "vitest";
import { Shell, Term } from "../../api";
import { useApp } from "../../store";
import * as terminals from "../../terminals";
import { remote, target, termTab } from "../../test/fixtures";
import { retry } from "../agents/cli";
import { createAPI } from "../api";
import { INSTALL_COMMAND, devin } from "./sessions";

vi.mock("../../buffers");
vi.mock("../../terminals");

const state = useApp.getState;
const api = createAPI("devin", []);

// A Devin with sessions, that answers as the real one (3000.18.13) does.
/** Its sessions, last used first. */
let sessions: { id: string; title: string | null }[];
/** Why it can't remove some, by id: the pid that has it open, or an error. */
let refuse: Record<string, number | string>;
/** The pid of its background process. */
let daemon: number | null;
/** What finding it prints; null when it isn't there. */
let path: string | null;
/** What it removed, and through what. */
let removed: string[];
/** Called before each removal. */
let onRemove: () => void;

const ok = (stdout: string) => ({ code: 0, stdout, stderr: "" });
const drop = (id: string, how: string) => {
  sessions = sessions.filter((s) => s.id !== id);
  removed.push(`${how} ${id}`);
};

function run(command: string, args: string[], stdin: string) {
  if (command !== "sh") {
    if (args[0] === "daemon") return ok(daemon ? `devin daemon 3000.18.13+ff4183aacc5a running (pid ${daemon}), 1 session loaded` : "no devin daemon is running");
    const list = sessions.slice(0, 50).map((s, i) => ({ ...s, short_id: s.id, working_directory: "/repo", last_activity_at: 1000 - i, state: null }));
    return ok(JSON.stringify(list, null, 2));
  }
  if (args[1].includes("command -v")) return path ? ok(path) : { code: 1, stdout: "", stderr: "" };
  if (args[1].includes("acp")) {
    const calls = stdin
      .trim()
      .split("\n")
      .map((l) => JSON.parse(l) as { jsonrpc: string; id: string; method: string; params: { sessionId: string } });
    if (calls.some((c) => c.jsonrpc !== "2.0")) return ok("exit:1");
    return ok(
      [
        ...calls.map(({ id, method, params }) => {
          if (method === "session/delete" && refuse[params.sessionId] === "daemon fails") return JSON.stringify({ id, error: { message: "busy" } });
          if (method === "session/delete") drop(params.sessionId, "daemon");
          return JSON.stringify({ jsonrpc: "2.0", id, result: {} });
        }),
        "exit:0",
      ].join("\n"),
    );
  }
  onRemove();
  return ok(
    args
      .slice(4)
      .map((id) => {
        const why = refuse[id];
        if (typeof why === "number") return `Error: Session ${id} is already open in another process (PID ${why}). Close the other instance before deleting it. `;
        if (why) return `${why} `;
        drop(id, "rm");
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
  devin.forget();
  retry.ms = 0;
  sessions = [
    { id: "brave-otter", title: "Fix the build" },
    { id: "0a68c73b-7b5a-4554-a5aa-f3098d635b68", title: null },
  ];
  refuse = {};
  daemon = null;
  path = "devin";
  removed = [];
  onRemove = () => {};
  vi.mocked(Term.Close).mockResolvedValue(undefined);
  vi.mocked(Term.Open).mockResolvedValue(undefined);
  vi.mocked(terminals.create).mockReturnValue({ cols: 80, rows: 24 });
  vi.mocked(Shell.Run).mockImplementation((async (_conn: string, o: { command: string; args: string[]; stdin: string }) =>
    run(o.command, o.args, o.stdin)) as unknown as typeof Shell.Run);
  useApp.setState({ ...useApp.getInitialState(), conn: remote, target, root: "/repo" }, true);
});

describe("running Devin", () => {
  it("opens it, and resumes a session", async () => {
    await devin.open(api);
    await devin.resume(api, { id: "brave-otter", title: "Fix the build" });
    expect(vi.mocked(Term.Open).mock.calls.map(([o]) => o.command)).toEqual(["devin", "devin --resume brave-otter"]);
    expect(state().terms).toMatchObject([
      { title: "devin", place: "panel", tag: "devin" },
      { title: "Fix the build", place: "editor", session: "brave-otter" },
    ]);
  });

  it("offers to install it when it's missing", async () => {
    path = null;
    const opening = devin.open(api, "editor");
    expect(await vi.waitUntil(() => state().dialog)).toMatchObject({ title: "Devin isn't installed", detail: INSTALL_COMMAND });
    await pick("install");
    await opening;
    expect(Term.Open).toHaveBeenCalledWith(expect.objectContaining({ command: `${INSTALL_COMMAND} && "$HOME/.local/bin/devin"` }));
  });
});

describe("listing sessions", () => {
  const list = () => devin.list(api, "c1", "/repo");

  it("asks Devin for those of the folder", async () => {
    path = "/home/me/.local/bin/devin";
    expect(await list()).toEqual([
      { id: "brave-otter", title: "Fix the build", mtime: 1000 },
      { id: "0a68c73b-7b5a-4554-a5aa-f3098d635b68", title: "Untitled session", mtime: 999 },
    ]);
    expect(Shell.Run).toHaveBeenLastCalledWith("c1", expect.objectContaining({ command: path, args: ["list", "--format", "json"], dir: "/repo" }));
  });

  it("leaves out ids that aren't safe in a command", async () => {
    sessions = ["--force", "a b", "a;b", "$(x)", "", "fine_1"].map((id) => ({ id, title: "t" }));
    expect((await list())?.map((s) => s.id)).toEqual(["fine_1"]);
  });

  it("tells no sessions from no Devin", async () => {
    sessions = [];
    expect(await list()).toEqual([]);
    devin.forget();
    path = null;
    expect(await list()).toBeNull();
  });

  it.each([
    [2, "", "error: unexpected argument '--format' found\n\nUsage: devin", "Update it with “devin update”"],
    [1, "", "warning\n\x1b[31mError: database is locked\x1b[0m\n", "database is locked"],
    [127, "", "", "Devin ended with status 127."],
    [0, "Welcome!", "", "can't be read"],
    [0, "{}", "", "can't be read"],
  ])("fails when it ends with %i, %j and %j", async (code, stdout, stderr, message) => {
    vi.mocked(Shell.Run).mockResolvedValueOnce(ok("devin")).mockResolvedValueOnce({ code, stdout, stderr });
    await expect(list()).rejects.toThrow(message);
  });
});

describe("removing sessions", () => {
  const remove = async (id = "brave-otter") => {
    const removing = devin.remove(api, { id, title: "t" });
    await pick("remove");
    return removing;
  };
  const removeAll = async () => {
    const removing = devin.removeAll(api);
    await pick("remove");
    return removing;
  };

  it("removes one, closing its tab first", async () => {
    useApp.setState({ terms: [termTab("t1", { session: "brave-otter", tag: "devin" }), termTab("t2")] });
    expect(await remove()).toBe(true);
    expect(Term.Close).toHaveBeenCalledWith("t1");
    expect(removed).toEqual(["rm brave-otter"]);
  });

  it("never passes on an id that is gone, as Devin would take it for the start of another", async () => {
    sessions = [{ id: "brave-otter-2", title: "Another" }];
    expect(await remove("brave-otter")).toBe(true);
    expect(removed).toEqual([]);
    expect(sessions).toHaveLength(1);
  });

  it("doesn't take one that is only too old to be listed for gone", async () => {
    sessions = Array.from({ length: 60 }, (_, i) => ({ id: `s-${i}`, title: null }));
    expect(await remove("s-55")).toBe(false);
    expect(state().toast?.text).toContain("Refresh the list.");
    expect(removed).toEqual([]);
  });

  it("removes one that Devin's background process still has open through that process", async () => {
    daemon = 9999;
    refuse = { "brave-otter": 9999 };
    expect(await remove()).toBe(true);
    expect(removed).toEqual(["daemon brave-otter"]);
  });

  it("says why the background process couldn't", async () => {
    daemon = 9999;
    vi.mocked(Shell.Run).mockImplementation((async (_c: string, o: { command: string; args: string[]; stdin: string }) => {
      refuse = { "brave-otter": o.args[1]?.includes("acp") ? "daemon fails" : 9999 };
      return run(o.command, o.args, o.stdin);
    }) as unknown as typeof Shell.Run);
    expect(await remove()).toBe(false);
    expect(state().toast?.text).toBe("Cannot remove the session: busy");
  });

  it("waits for the Devin of a closed tab to end, but not forever", async () => {
    let tries = 0;
    daemon = 9999;
    refuse = { "brave-otter": 1234 };
    onRemove = () => {
      if (++tries === 3) refuse = {};
    };
    expect(await remove()).toBe(true);
    expect(removed).toEqual(["rm brave-otter"]);

    sessions = [{ id: "brave-otter", title: null }];
    refuse = { "brave-otter": 1234 };
    tries = 3;
    expect(await remove()).toBe(false);
    expect(tries).toBe(3 + retry.times + 1);
    expect(state().toast).toMatchObject({ text: "Cannot remove the session: Devin is still running it.", error: true });
  });

  it("removes all, also those Devin lists only once others are gone", async () => {
    sessions = Array.from({ length: 120 }, (_, i) => ({ id: `s-${i}`, title: null }));
    expect(await removeAll()).toBe(true);
    expect(sessions).toEqual([]);
    expect(state().toast?.text).toBe("Removed 120 Devin sessions.");
  });

  it("removes what it can, and says why some are left", async () => {
    refuse = { "brave-otter": "Error: read-only" };
    expect(await removeAll()).toBe(true);
    expect(sessions.map((s) => s.id)).toEqual(["brave-otter"]);
    expect(state().toast).toMatchObject({ text: "Cannot remove all sessions: read-only", error: true });
  });

  it("fails without Devin", async () => {
    path = null;
    expect(await remove()).toBe(false);
    expect(state().toast?.text).toContain("Devin isn't installed on me@box.");
  });
});
