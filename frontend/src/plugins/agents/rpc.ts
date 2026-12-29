// Asks an agent's own server about its sessions: JSON-RPC in lines over stdin and stdout, in
// one run of the program for each batch of calls.
import type { MatrixPluginAPI } from "../api";

export interface Call {
  method: string;
  params: Record<string, unknown>;
}

export type Reply = { result: unknown; error?: undefined } | { error: string };

export interface RpcServer {
  /** The agent's name, for errors. */
  name: string;
  /** The arguments that start the server, as words for the shell. */
  args: string;
  /** What is sent before the calls; the first has the id INIT, as the only one that is answered. */
  handshake: object[];
  /** Added to each request, such as the protocol's version. */
  envelope?: object;
}

/** What the ids of the requests start with; the script counts replies by it. */
const ID = "matrix-";
export const INIT = `${ID}init`;
export const CLIENT = { name: "matrix", title: "Matrix", version: "1.0.0" };

/**
 * Runs the server of the program ($1) with the requests of the input, and prints what it
 * answers and its exit status. A server drops requests it hasn't answered when its input ends,
 * so the input stays open until all replies ($2) are there, the server ends, or 30 seconds
 * pass. A program that npm installed needs the node next to it, which PATH may lack when the
 * program was found by its path.
 */
const script = (args: string) => `out=$(mktemp) || exit 1
trap 'rm -f "$out"' EXIT
case "$1" in /*) PATH="$(dirname "$1"):$PATH"; export PATH ;; esac
{
  cat
  n=0
  while [ "$n" -lt 300 ] && ! grep -q '^exit:' "$out" && [ "$(grep -c '"id":"${ID}' "$out")" -lt "$2" ]; do
    sleep 0.1
    n=$((n + 1))
  done
} | { "$1" ${args}; echo "exit:$?"; } >"$out"
cat "$out"`;

/** Longest error shown: some answer an unknown method with the names of all they know. */
const MAX_ERROR = 300;
export const clip = (s: string) => (s.length > MAX_ERROR ? `${s.slice(0, MAX_ERROR)}…` : s);

/** The last line a program wrote, without colours: what it failed with. */
export const lastLine = (output: string) =>
  output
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
 * Makes the calls in one run of the program at `path`, and resolves to their replies, in the
 * same order. It rejects when the server doesn't answer them all.
 */
export async function callServer(api: MatrixPluginAPI, server: RpcServer, path: string, calls: Call[]): Promise<Reply[]> {
  const { name, args, handshake, envelope } = server;
  const requests = [...handshake, ...calls.map((c, i) => ({ id: `${ID}${i}`, ...c }))];
  const { stdout, stderr } = await api.exec("sh", ["-c", script(args), "sh", path, String(calls.length + 1)], {
    // The home folder: the settings of the open one don't matter here.
    cwd: "",
    stdin: requests.map((r) => `${JSON.stringify({ ...envelope, ...r })}\n`).join(""),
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
    if (!m) throw new Error(clip((exit && lastLine(stderr)) || (exit ? `${name} ended with status ${exit}.` : `${name} didn't answer.`)));
    return m.error ? { error: m.error.message ?? `${name} failed.` } : { result: m.result };
  });
}
