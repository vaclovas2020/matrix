// The built-in TypeScript plugin: runs a TypeScript language server where the workspace is,
// for errors across the whole project, completion, hover, go to definition, formatting and
// the outline in TypeScript and JavaScript files. Until it is ready, and whenever it isn't
// running or installed, Monaco's own worker answers, checking one file at a time
// (see lsp/fallback.ts).
import type { PluginModule } from "../api";

/**
 * Picks the server, in the workspace's folder. TypeScript 7 and later have one built in
 * (`tsc --lsp`): the project's own, else the one on PATH. Older ones have none, and
 * typescript-language-server serves them, which in turn can't run TypeScript 7, as it needs
 * the tsserver.js older ones ship. Nothing found exits as a missing command does (127), so
 * Matrix offers the install.
 */
export const LAUNCHER = [
  'native() { case "$("$1" --version 2>/dev/null)" in "Version "[7-9].*|"Version "[1-9][0-9]*) return 0;; esac; return 1; }',
  "if [ -x node_modules/.bin/tsc ] && native node_modules/.bin/tsc; then exec node_modules/.bin/tsc --lsp --stdio; fi",
  "if command -v tsc >/dev/null 2>&1 && native tsc; then exec tsc --lsp --stdio; fi",
  "if command -v typescript-language-server >/dev/null 2>&1; then exec typescript-language-server --stdio; fi",
  "exit 127",
].join("\n");

export const TS_SERVER = {
  id: "typescript",
  name: "TypeScript",
  // Monaco's ids, which .tsx, .mts, .jsx, .mjs and .cjs files have too.
  languages: ["typescript", "javascript"],
  // TypeScript parses a file by its language id, so JSX files need theirs.
  languageIds: { ".tsx": "typescriptreact", ".jsx": "javascriptreact" },
  command: "sh",
  args: ["-c", LAUNCHER],
  // Where npm installs global tools for those who set its prefix in their home folder, and
  // where Volta keeps them and Node, which a login shell's PATH often lacks.
  paths: ["$HOME/.npm-global/bin", "$HOME/.volta/bin"],
  // TypeScript 7, whose server is built in.
  install: { command: "npm install -g typescript", label: "Install TypeScript" },
  // Or in Docker, in an image of Node with TypeScript 7, with the same launcher. A project's
  // own TypeScript 7 in node_modules is built for the machine it was installed on, which
  // may not be the container's Linux; then the image's TypeScript serves it.
  docker: {
    image: "matrix-lsp/typescript",
    dockerfile: "FROM docker.io/library/node:lts-slim\nRUN npm install -g typescript\n",
  },
};

const typescript: PluginModule = {
  activate(api) {
    api.languages.registerServer(TS_SERVER);
  },
};

export default typescript;
