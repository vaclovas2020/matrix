import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import "./index.css";
import "./monaco-setup";
import { restoreWorkspace } from "./connect"; // also registers backend event handlers
import "./closing"; // asks before a window with unsaved files closes
import "./about"; // Matrix › About Matrix
import { greetNewVersion } from "./changelog"; // also Matrix › Release Notes…
import "./menu"; // File › Recent Workspaces and Close Workspace
import "./appmenu"; // Edit › Undo, Redo and Find/Replace, the Git menu, and which items are enabled
import "./title"; // names the window after its workspace, for the Dock and Window menu
import { loadUpdateStatus } from "./updates";
import { startPlugins } from "./plugins/host"; // also Matrix › Plugins…
import { startLanguageServers } from "./lsp/servers";
import { useApp } from "./store";
import App from "./App";

startLanguageServers();
void startPlugins();

// The release notes open after the workspace is back, so its tabs don't hide them.
void Promise.all([loadUpdateStatus(), restoreWorkspace().catch(() => {})]).then(() => greetNewVersion(useApp.getState().update.version));

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
