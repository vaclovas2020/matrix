// The built-in Codex plugin: a Codex view in the sidebar with the sessions of the open folder,
// "Codex" buttons in the status bar and the terminal panel, and a new Codex session in blank
// tabs. It uses the same API as installed plugins.
import { registerAgent } from "../agents/register";
import type { PluginModule } from "../api";
import { codex } from "./sessions";

const plugin: PluginModule = { activate: (api) => registerAgent(api, codex) };

export default plugin;
