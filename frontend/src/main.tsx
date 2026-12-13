import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import "./index.css";
import "./monaco-setup";
import { restoreWorkspace } from "./connect"; // also registers backend event handlers
import "./closing"; // asks before a window with unsaved files closes
import "./about"; // Matrix › About Matrix
import "./menu"; // File › Recent Workspaces and Close Workspace
import "./title"; // names the window after its workspace, for the Dock and Window menu
import { loadUpdateStatus } from "./updates";
import App from "./App";

void loadUpdateStatus();
void restoreWorkspace();

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
