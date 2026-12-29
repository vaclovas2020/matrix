// The built-in Codex plugin: a Codex view in the sidebar with the sessions of the open folder,
// "Codex" buttons in the status bar and the terminal panel, and a new Codex session in blank
// tabs. It uses the same API as installed plugins.
import { SessionsPanel } from "../agents/SessionsPanel";
import type { PluginModule } from "../api";
import { codex } from "./sessions";

const { icon, iconClass } = codex;
const runTitle = ({ remote }: { remote: boolean }) => (remote ? "Run Codex on the remote host" : "Run Codex locally");

const plugin: PluginModule = {
  activate(api) {
    api.sidebar.registerView({
      id: "codex",
      title: "Codex",
      icon,
      render: () => (
        <div className="flex min-h-0 flex-1 flex-col">
          <SessionsPanel api={api} agent={codex} />
        </div>
      ),
    });
    api.statusBar.registerItem({ id: "codex", label: "Codex", title: runTitle, icon, run: () => codex.open(api, "editor") });
    api.terminalPanel.registerButton({ id: "codex", label: "Codex", title: runTitle, icon, iconClass, run: () => codex.open(api) });
    api.sessions.registerOption({
      id: "codex",
      label: "New Codex Session",
      detail: ({ where }) => `Codex on ${where}`,
      icon,
      iconClass,
      run: () => codex.open(api, "editor"),
    });
  },
};

export default plugin;
