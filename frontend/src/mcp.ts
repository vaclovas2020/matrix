// Shows the changes agents make to files with matrix-cli, the MCP server (see internal/mcp).
import { useEffect } from "react";
import { MCP } from "./api";
import { refreshStatus } from "./git";
import { refreshTree, syncOpenFiles, useApp } from "./store";

/** How often matrix-cli's log of changes is checked. */
export const CHANGES_MS = 2000;

/**
 * Brings the open tabs, the file tree and the git status up to date when agents changed files of
 * the workspace. Tabs with unsaved edits keep them. Used once, by the status bar, which is
 * always there.
 */
export function useMcpRefresh() {
  const connId = useApp((s) => s.conn?.id);
  const root = useApp((s) => s.root);

  useEffect(() => {
    if (!connId || !root) return;
    let timer: number | undefined;
    let stopped = false;
    let cursor = "";
    const check = async () => {
      // Without an answer, as when the host is slow, the next check covers this one too.
      const res = await MCP.Changes(connId, root, cursor).catch(() => null);
      if (!res || stopped) return;
      cursor = res.cursor;
      if (!res.changed) return;
      refreshTree();
      void refreshStatus();
      await syncOpenFiles(root);
    };
    const tick = async () => {
      if (!document.hidden) await check();
      if (!stopped) timer = window.setTimeout(tick, CHANGES_MS);
    };
    void tick();
    return () => {
      stopped = true;
      window.clearTimeout(timer);
    };
  }, [connId, root]);
}
