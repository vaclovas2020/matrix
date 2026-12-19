// Bundles Monaco locally (no CDN) and wires its web workers through Vite.
import * as monaco from "monaco-editor";
import EditorWorker from "monaco-editor/editor/editor.worker?worker";
import JsonWorker from "monaco-editor/languages/features/json/json.worker?worker";
import CssWorker from "monaco-editor/languages/features/css/css.worker?worker";
import HtmlWorker from "monaco-editor/languages/features/html/html.worker?worker";
import TsWorker from "monaco-editor/languages/features/typescript/ts.worker?worker";
import { registerGoModLanguages } from "./golang";
import { installWorkerFallback } from "./lsp/fallback";

self.MonacoEnvironment = {
  getWorker(_workerId: string, label: string): Worker {
    switch (label) {
      case "json":
        return new JsonWorker();
      case "css":
      case "scss":
      case "less":
        return new CssWorker();
      case "html":
      case "handlebars":
      case "razor":
        return new HtmlWorker();
      case "typescript":
      case "javascript":
        return new TsWorker();
      default:
        return new EditorWorker();
    }
  },
};

registerGoModLanguages(monaco.languages);

// Files are opened one at a time from a remote host, so cross-file semantic checks would
// only produce noise ("cannot find module ..."). Keep syntax checks.
for (const defaults of [monaco.typescript.typescriptDefaults, monaco.typescript.javascriptDefaults]) {
  defaults.setDiagnosticsOptions({ noSemanticValidation: true, noSyntaxValidation: false });
}

// A language server for TypeScript or JavaScript, such as the built-in plugin's, takes over
// from the worker while it runs, as it sees the whole project rather than one file.
installWorkerFallback(monaco.languages, { typescript: monaco.typescript.typescriptDefaults, javascript: monaco.typescript.javascriptDefaults });

export { monaco };
