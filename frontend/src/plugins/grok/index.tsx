// The built-in Grok plugin: a Grok view in the sidebar with the sessions of the open folder,
// "Grok" buttons in the status bar and the terminal panel, and a new Grok session in blank
// tabs. It uses the same API as installed plugins.
import { registerAgent } from "../agents/register";
import type { PluginModule } from "../api";
import { grok } from "./sessions";

const plugin: PluginModule = { activate: (api) => registerAgent(api, grok) };

export default plugin;
