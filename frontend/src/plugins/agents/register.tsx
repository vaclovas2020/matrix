import type { MatrixPluginAPI } from "../api";
import type { Agent } from "./cli";
import { SessionsPanel } from "./SessionsPanel";

/**
 * Adds an agent to the app: a view in the sidebar with its sessions of the open folder, buttons
 * in the status bar and the terminal panel, and a new session in blank tabs.
 */
export function registerAgent(api: MatrixPluginAPI, agent: Agent) {
  const { name, shortName, tag: id, icon, iconClass } = agent;
  const title = ({ remote }: { remote: boolean }) => (remote ? `Run ${name} on the remote host` : `Run ${name} locally`);
  api.sidebar.registerView({
    id,
    title: shortName,
    icon,
    render: () => (
      <div className="flex min-h-0 flex-1 flex-col">
        <SessionsPanel api={api} agent={agent} />
      </div>
    ),
  });
  api.statusBar.registerItem({ id, label: name, title, icon, run: () => agent.open(api, "editor") });
  api.terminalPanel.registerButton({ id, label: name, title, icon, iconClass, run: () => agent.open(api) });
  api.sessions.registerOption({
    id,
    label: `New ${name} Session`,
    detail: ({ where }) => `${name} on ${where}`,
    icon,
    iconClass,
    run: () => agent.open(api, "editor"),
  });
}
