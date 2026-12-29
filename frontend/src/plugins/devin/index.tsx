// The built-in Devin plugin: a Devin view in the sidebar with the sessions of the open folder,
// "Devin" buttons in the status bar and the terminal panel, and a new Devin session in blank
// tabs. It uses the same API as installed plugins.
import { registerAgent } from "../agents/register";
import type { PluginModule } from "../api";
import { devin } from "./sessions";

const plugin: PluginModule = { activate: (api) => registerAgent(api, devin) };

export default plugin;
