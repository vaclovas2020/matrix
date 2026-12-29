// Asks Codex about its sessions, through the server it has for editors (`codex app-server`).
// Codex keeps sessions in files it compresses and splits, and in databases, so they aren't
// read directly.
import { CLIENT, INIT, callServer, clip, type Call, type Reply, type RpcServer } from "../agents/rpc";
import type { MatrixPluginAPI } from "../api";

const SERVER: RpcServer = {
  name: "Codex",
  args: "app-server",
  handshake: [{ id: INIT, method: "initialize", params: { clientInfo: CLIENT } }, { method: "initialized" }],
};

/**
 * Makes the calls in one run of the Codex at `codex`, and resolves to their replies, in the
 * same order. It rejects when Codex doesn't answer them all.
 */
export async function callCodex(api: MatrixPluginAPI, codex: string, calls: Call[]): Promise<Reply[]> {
  const replies = await callServer(api, SERVER, codex, calls);
  return replies.map((r) => {
    if (r.error === undefined) return r;
    return { error: /unknown variant/.test(r.error) ? "This version of Codex is too old for that. Update it with “codex update”." : clip(r.error) };
  });
}
