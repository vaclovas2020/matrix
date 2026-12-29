// The built-in Claude Code plugin: a Claude view in the sidebar with the sessions of the open
// folder, "Claude Code" buttons in the status bar and the terminal panel, and a new Claude
// Code session in blank tabs. It uses the same API as installed plugins.
import { registerAgent } from "../agents/register";
import type { PluginModule } from "../api";
import { claude } from "./sessions";

const claudeCode: PluginModule = { activate: (api) => registerAgent(api, claude) };

export default claudeCode;
