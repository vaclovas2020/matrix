import { SessionsPanel } from "../agents/SessionsPanel";
import type { MatrixPluginAPI } from "../api";
import { claude } from "./sessions";

/** Claude Code sessions of the open folder; a click continues one in a tab of the main area. */
export const ClaudePanel = ({ api }: { api: MatrixPluginAPI }) => <SessionsPanel api={api} agent={claude} />;
