// The built-in Claude Code plugin: a Claude view in the sidebar with the sessions of the open
// folder, "Claude Code" buttons in the status bar and the terminal panel, and a new Claude
// Code session in blank tabs. It uses the same API as installed plugins.
import type { PluginModule } from "../api";
import { ClaudePanel } from "./ClaudePanel";
import { ICON, openClaude } from "./sessions";

const runTitle = ({ remote }: { remote: boolean }) => (remote ? "Run Claude Code on the remote host" : "Run Claude Code locally");

const claudeCode: PluginModule = {
  activate(api) {
    api.sidebar.registerView({
      id: "claude",
      title: "Claude",
      icon: ICON,
      render: () => (
        <div className="flex min-h-0 flex-1 flex-col">
          <ClaudePanel api={api} />
        </div>
      ),
    });
    api.statusBar.registerItem({ id: "claude", label: "Claude Code", title: runTitle, icon: ICON, run: () => openClaude(api, "editor") });
    api.terminalPanel.registerButton({ id: "claude", label: "Claude Code", title: runTitle, icon: ICON, iconClass: "text-orange-400", run: () => openClaude(api) });
    api.sessions.registerOption({
      id: "claude",
      label: "New Claude Code Session",
      detail: ({ where }) => `Claude Code on ${where}`,
      icon: ICON,
      iconClass: "text-orange-400",
      run: () => openClaude(api, "editor"),
    });
  },
};

export default claudeCode;
