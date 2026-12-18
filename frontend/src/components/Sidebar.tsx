import { useState } from "react";
import { basename } from "../api";
import { reconnect } from "../connect";
import { refreshStatus } from "../git";
import { shownView, useContributions } from "../plugins/registry";
import { disconnect, isLocal, openLocal, refreshTree, useApp } from "../store";
import { ConnectionPanel, FolderPicker } from "./ConnectionPanel";
import { FileTree } from "./FileTree";
import { GitPanel } from "./GitPanel";
import { Button, IconButton, SectionHeader } from "./ui";

export function Sidebar() {
  const open = useApp((s) => s.sidebarOpen);
  const pluginViews = useContributions((s) => s.sidebarViews);
  const view = shownView(
    useApp((s) => s.sidebarView),
    pluginViews,
  );
  const pluginView = pluginViews.find((v) => v.id === view);
  const lost = useApp((s) => !s.conn && !!s.root);
  return (
    // Hidden rather than removed, so the file tree keeps its expanded folders.
    <div className={`h-full flex-col bg-panel ${open ? "flex" : "hidden"}`}>
      {lost && <Disconnected />}
      <div className={`min-h-0 flex-1 flex-col ${view === "files" ? "flex" : "hidden"}`}>
        <Files />
      </div>
      {view === "git" && (
        <div className="flex min-h-0 flex-1 flex-col">
          <GitPanel />
        </div>
      )}
      {pluginView && (
        <div key={pluginView.id} className="flex min-h-0 flex-1 flex-col">
          {pluginView.render()}
        </div>
      )}
    </div>
  );
}

function Files() {
  const conn = useApp((s) => s.conn);
  const root = useApp((s) => s.root);
  const treeVersion = useApp((s) => s.treeVersion);
  const local = isLocal(conn);

  if (!root) return conn ? <FolderPicker /> : <ConnectionPanel />;
  return (
    <>
      <SectionHeader
        actions={
          <>
            <IconButton
              icon="refresh"
              title="Refresh"
              onClick={() => {
                refreshTree();
                void refreshStatus();
              }}
              disabled={!conn}
            />
            {local && <IconButton icon="folder" title="Open Local File or Folder… (⌘O)" onClick={() => void openLocal()} />}
            <IconButton icon={local ? "close" : "plug"} title={local ? "Close Folder" : "Disconnect"} onClick={() => void disconnect()} />
          </>
        }
      >
        <span title={root}>{basename(root)}</span>
      </SectionHeader>
      <div className="min-h-0 flex-1 overflow-auto">
        <FileTree key={`${local ? "local" : "remote"}:${root}`} refreshKey={treeVersion} />
      </div>
    </>
  );
}

function Disconnected() {
  const target = useApp((s) => s.target);
  const [reconnecting, setReconnecting] = useState(false);
  return (
    <div className="m-2 flex flex-col gap-2 rounded bg-danger/10 p-2 ring-1 ring-danger/40">
      <span>Disconnected from {target?.host}.</span>
      <Button
        variant="primary"
        disabled={reconnecting}
        onClick={async () => {
          setReconnecting(true);
          await reconnect();
          setReconnecting(false);
        }}
      >
        {reconnecting ? "Reconnecting…" : "Reconnect"}
      </Button>
    </div>
  );
}
