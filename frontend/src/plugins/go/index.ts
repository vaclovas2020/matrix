// The built-in Go plugin: runs gopls where the workspace is, for errors, completion, hover,
// go to definition, formatting and the outline in Go files, and errors, hover and fixes in
// go.mod and go.work. It uses the same API as installed plugins, so it is also the example
// for writing a plugin for another language.
import type { PluginModule } from "../api";

export const GOPLS = {
  id: "gopls",
  name: "gopls",
  languages: ["go", "go.mod", "go.work"],
  command: "gopls",
  args: [],
  // Where `go install` puts it, which a login shell's PATH often lacks.
  paths: ["$HOME/go/bin"],
  install: { command: "go install golang.org/x/tools/gopls@latest", label: "Install gopls" },
};

const go: PluginModule = {
  activate(api) {
    api.languages.registerServer(GOPLS);
  },
};

export default go;
