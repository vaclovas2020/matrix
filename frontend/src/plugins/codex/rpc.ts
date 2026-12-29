// Asks Codex about its sessions, through the server it has for editors (`codex app-server`,
// JSON-RPC in lines over stdin and stdout). Codex keeps sessions in files it compresses and
// splits, and in databases, so they aren't read directly.
import type { MatrixPluginAPI } from "../api";

export interface Call {
  method: string;
  params: Record<string, unknown>;
}

export type Reply = { result: unknown; error?: undefined } | { error: string };

/** What the ids of the requests start with; the script counts replies by it. */
const ID = "matrix-";

/**
 * Runs the server ($1) with the requests of the input, and prints what it answers and its exit
 * status. The server drops requests it hasn't answered when its input ends, so the input stays
 * open until all replies ($2) are there, the server ends, or 30 seconds pass. An npm-installed
 * Codex needs the node next to it, which PATH may lack when Codex was found by its path.
 */
export const SCRIPT = `out=$(mktemp) || exit 1
trap 'rm -f "$out"' EXIT
case "$1" in /*) PATH="$(dirname "$1"):$PATH"; export PATH ;; esac
{
  cat
  n=0
  while [ "$n" -lt 300 ] && ! grep -q '^exit:' "$out" && [ "$(grep -c '"id":"${ID}' "$out")" -lt "$2" ]; do
    sleep 0.1
    n=$((n + 1))
  done
} | { "$1" app-server; echo "exit:$?"; } >"$out"
cat "$out"`;

/** Longest error shown: Codex answers an unknown method with the names of all it knows. */
const MAX_ERROR = 300;
const clip = (s: string) => (s.length > MAX_ERROR ? `${s.slice(0, MAX_ERROR)}…` : s);

/** The last line a program wrote to stderr, without colours: what it failed with. */
const lastLine = (stderr: string) =>
  stderr
    // oxlint-disable-next-line no-control-regex
    .replace(/\x1b\[[0-9;]*m/g, "")
    .trim()
    .split("\n")
    .pop()!
    .trim();

interface Message {
  id?: unknown;
  result?: unknown;
  error?: { message?: string };
}

function parse(line: string): Message | null {
  try {
    const m: unknown = JSON.parse(line);
    return m && typeof m === "object" ? m : null;
  } catch {
    return null;
  }
}

/**
 * Makes the calls in one run of the Codex at `codex`, and resolves to their replies, in the
 * same order. It rejects when Codex doesn't answer them all.
 */
export async function callCodex(api: MatrixPluginAPI, codex: string, calls: Call[]): Promise<Reply[]> {
  const requests = [
    { id: `${ID}init`, method: "initialize", params: { clientInfo: { name: "matrix", title: "Matrix", version: "1.0.0" } } },
    { method: "initialized" },
    ...calls.map((c, i) => ({ id: `${ID}${i}`, ...c })),
  ];
  const { stdout, stderr } = await api.exec("sh", ["-c", SCRIPT, "sh", codex, String(calls.length + 1)], {
    // The home folder: the settings of the open one don't matter here.
    cwd: "",
    stdin: requests.map((r) => `${JSON.stringify(r)}\n`).join(""),
    timeout: 90000,
  });
  const replies = new Map<unknown, Message>();
  let exit = 0;
  for (const line of stdout.split("\n")) {
    const status = /^exit:(\d+)$/.exec(line);
    if (status) exit = Number(status[1]);
    const m = parse(line);
    if (m?.id !== undefined && ("result" in m || "error" in m)) replies.set(m.id, m);
  }
  return calls.map((_, i) => {
    const m = replies.get(`${ID}${i}`);
    if (!m) throw new Error(clip((exit && lastLine(stderr)) || (exit ? `Codex ended with status ${exit}.` : "Codex didn't answer.")));
    if (!m.error) return { result: m.result };
    const message = m.error.message ?? "Codex failed.";
    return { error: /unknown variant/.test(message) ? "This version of Codex is too old for that. Update it with “codex update”." : clip(message) };
  });
}
