import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ExecOptions, MatrixPluginAPI } from "../api";
import { callCodex } from "./rpc";

// Node's modules, as far as they are used here: the app's code has no types for them.
const { execFile } = await vi.importActual<{
  execFile(
    file: string,
    args: string[],
    opts: object,
    done: (e: { code?: unknown } | null, stdout: string, stderr: string) => void,
  ): { stdin: { on(event: "error", listener: () => void): void; end(data?: string): void } };
}>("node:child_process");
const { mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } = await vi.importActual<{
  mkdirSync(path: string): void;
  mkdtempSync(prefix: string): string;
  readdirSync(path: string): string[];
  rmSync(path: string, opts: object): void;
  writeFileSync(path: string, data: string, opts: { mode: number }): void;
}>("node:fs");
const { tmpdir } = await vi.importActual<{ tmpdir(): string }>("node:os");

const exec = vi.fn<MatrixPluginAPI["exec"]>();
const api = { exec } as unknown as MatrixPluginAPI;
const list = { method: "thread/list", params: { cwd: "/repo" } };
const answers = (...lines: unknown[]) => lines.map((l) => (typeof l === "string" ? l : JSON.stringify(l))).join("\n");

beforeEach(() => void exec.mockReset());

describe("calling Codex", () => {
  it("introduces itself, then sends the calls", async () => {
    exec.mockResolvedValue({ code: 0, stderr: "", stdout: answers({ id: "matrix-init", result: {} }, { id: "matrix-0", result: 1 }, "exit:0") });
    await callCodex(api, "/opt/codex", [list]);
    const [command, args, opts] = exec.mock.calls[0];
    expect(command).toBe("sh");
    expect(args?.slice(2)).toEqual(["sh", "/opt/codex", "2"]);
    expect(opts?.cwd).toBe("");
    expect(
      opts?.stdin
        ?.trim()
        .split("\n")
        .map((l) => JSON.parse(l)),
    ).toMatchObject([{ id: "matrix-init", method: "initialize" }, { method: "initialized" }, { id: "matrix-0", ...list }]);
  });

  it("matches replies to calls, whatever their order, and skips the rest", async () => {
    exec.mockResolvedValue({
      code: 0,
      stderr: "",
      stdout: answers(
        "not json",
        "null",
        { method: "thread/deleted", params: {} },
        { id: "matrix-1", error: { message: "nope" } },
        { id: "matrix-1", method: "asks/something" },
        { id: "matrix-0", result: { a: 1 } },
        { id: "matrix-2", error: {} },
        "exit:0",
      ),
    });
    expect(await callCodex(api, "codex", [list, list, list])).toEqual([{ result: { a: 1 } }, { error: "nope" }, { error: "Codex failed." }]);
  });

  it("asks to update a Codex that doesn't know a method", async () => {
    exec.mockResolvedValue({
      code: 0,
      stderr: "",
      stdout: answers({ id: "matrix-0", error: { message: `Invalid request: unknown variant \`thread/delete\`, expected one of ${"x".repeat(5000)}` } }),
    });
    expect((await callCodex(api, "codex", [list]))[0].error).toContain("codex update");
  });

  it("cuts long errors short", async () => {
    exec.mockResolvedValue({ code: 0, stderr: "", stdout: answers({ id: "matrix-0", error: { message: "x".repeat(5000) } }) });
    expect((await callCodex(api, "codex", [list]))[0].error).toHaveLength(301);
  });

  it.each([
    ["what it failed with", "warning\n\x1b[31mError: bad config\x1b[0m\n", "exit:1", "Error: bad config"],
    ["its status, when it says nothing", "", "exit:127", "Codex ended with status 127."],
    ["that it didn't answer", "just a warning", "exit:0", "Codex didn't answer."],
  ])("fails with %s", async (_, stderr, exit, message) => {
    exec.mockResolvedValue({ code: 0, stderr, stdout: answers({ id: "matrix-init", result: {} }, exit) });
    await expect(callCodex(api, "codex", [list])).rejects.toThrow(message);
  });
});

// The script itself, with a server that, like Codex's, answers late and only while its input is open.
describe("the script that runs the server", () => {
  let dir: string;
  const program = (name: string, body: string) => {
    writeFileSync(`${dir}/${name}`, `#!/bin/sh\n${body}\n`, { mode: 0o755 });
    return `${dir}/${name}`;
  };
  const run = (command: string, args: string[] = [], opts: ExecOptions = {}) =>
    new Promise<{ code: number; stdout: string; stderr: string }>((resolve) => {
      const child = execFile(command, args, { env: { PATH: "/usr/bin:/bin", TMPDIR: `${dir}/tmp` } }, (e, stdout, stderr) =>
        resolve({ code: typeof e?.code === "number" ? e.code : 0, stdout, stderr }),
      );
      child.stdin.on("error", () => {});
      child.stdin.end(opts.stdin);
    });

  beforeEach(() => {
    dir = mkdtempSync(`${tmpdir()}/matrix codex-`);
    mkdirSync(`${dir}/tmp`);
    exec.mockImplementation(run);
  });
  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  it("keeps the input open until every call is answered, and leaves nothing behind", async () => {
    const codex = program("codex", `[ "$1" = app-server ] || exit 9
read -r _; echo '{"id":"matrix-init","result":{}}'
read -r _; read -r _; read -r _
(sleep 0.4; echo '{"id":"matrix-0","result":"a"}'; echo '{"error":{"message":"no"},"id":"matrix-1"}') & answer=$!
read -r _ || kill "$answer" 2>/dev/null
wait`);
    expect(await callCodex(api, codex, [list, list])).toEqual([{ result: "a" }, { error: "no" }]);
    expect(readdirSync(`${dir}/tmp`)).toEqual([]);
  });

  it("doesn't wait for a server that ended", async () => {
    const started = Date.now();
    await expect(callCodex(api, program("codex", "echo 'unrecognized subcommand' >&2; exit 2"), [list])).rejects.toThrow("unrecognized subcommand");
    expect(Date.now() - started).toBeLessThan(4000);
  });

  it("finds the programs next to Codex, such as npm's node", async () => {
    const codex = program("codex", "exec codex-helper");
    program("codex-helper", `echo '{"id":"matrix-0","result":"helped"}'`);
    expect(await callCodex(api, codex, [list])).toEqual([{ result: "helped" }]);
  });
});
