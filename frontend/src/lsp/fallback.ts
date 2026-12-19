// Monaco's own TypeScript and JavaScript worker, kept as the fallback for a language server.
// The worker answers for a file until a running server has it open and offers the same
// feature, and its checks are off while a server checks the language. Everything comes back
// when the server stops, fails or isn't installed.
//
// Monaco registers the worker's providers once, when the language is first used, and doesn't
// do so again when its mode configuration changes. So the providers are wrapped as they are
// registered, and ask before each answer whether a server answers instead.
import type * as Monaco from "monaco-editor";
import type * as lsp from "vscode-languageserver-protocol";

/** The languages Monaco's worker serves. */
export const WORKER_LANGUAGES = ["typescript", "javascript"];

/**
 * The worker's providers that make way for a server, by the function that registers them:
 * the method that answers, and the server capability that answers instead. Others, such as
 * rename and references, have no counterpart in Matrix's client and stay.
 */
const GATED = {
  registerCompletionItemProvider: ["provideCompletionItems", "completionProvider"],
  registerHoverProvider: ["provideHover", "hoverProvider"],
  registerSignatureHelpProvider: ["provideSignatureHelp", "signatureHelpProvider"],
  registerDefinitionProvider: ["provideDefinition", "definitionProvider"],
  registerDocumentSymbolProvider: ["provideDocumentSymbols", "documentSymbolProvider"],
} as const satisfies Record<string, readonly [string, keyof lsp.ServerCapabilities]>;

/** A server capability that takes over from the worker. */
export type Capability = (typeof GATED)[keyof typeof GATED][1];

/** Whether a server answers for the model with the capability; servers.ts says. */
export type Served = (model: Monaco.editor.ITextModel, capability: Capability) => boolean;

let served: Served = () => false;

/** Sets what decides whether a server answers for a model instead of the worker. */
export function setServed(fn: Served) {
  served = fn;
}

/** What the worker's diagnostics can be set with, for one language. */
interface Defaults {
  getDiagnosticsOptions(): Monaco.typescript.DiagnosticsOptions;
  setDiagnosticsOptions(options: Monaco.typescript.DiagnosticsOptions): void;
}

/** The worker's settings by language, and the checks it runs when no server checks. */
const workers = new Map<string, { defaults: Defaults; own: Monaco.typescript.DiagnosticsOptions }>();

/** The worker's checks while a server checks the language. */
const NO_CHECKS: Monaco.typescript.DiagnosticsOptions = { noSemanticValidation: true, noSyntaxValidation: true, noSuggestionDiagnostics: true };

/** Wraps a worker's provider so that it answers nothing for a model a server answers for. */
function gated<P extends object>(provider: P, method: string, capability: Capability): P {
  const answer = (provider as Record<string, unknown>)[method];
  if (typeof answer !== "function") return provider;
  // Everything else, such as its trigger characters and its own state, comes from the provider.
  const wrapped = Object.create(provider) as Record<string, unknown>;
  wrapped[method] = (model: Monaco.editor.ITextModel, ...rest: unknown[]) => (served(model, capability) ? null : answer.call(provider, model, ...rest));
  return wrapped as P;
}

/**
 * Makes Monaco's worker the fallback for language servers. Called once, before any file opens,
 * with Monaco's languages API and the worker's settings by language.
 */
export function installWorkerFallback(languages: typeof Monaco.languages, defaults: Record<string, Defaults>) {
  for (const [lang, d] of Object.entries(defaults)) workers.set(lang, { defaults: d, own: d.getDiagnosticsOptions() });
  const api = languages as unknown as Record<string, (selector: Monaco.languages.LanguageSelector, provider: object) => Monaco.IDisposable>;
  for (const [fn, [method, capability]] of Object.entries(GATED)) {
    const register = api[fn];
    api[fn] = (selector, provider) =>
      // The worker registers for its language by name; plugins' servers register lists.
      register.call(languages, selector, typeof selector === "string" && WORKER_LANGUAGES.includes(selector) ? gated(provider, method, capability) : provider);
  }
}

/** The languages whose checks a server runs now, so the worker's are off. */
let checked = new Set<string>();

/** Turns the worker's checks off for the languages a running server checks, and on for the rest. */
export function setCheckedLanguages(languages: Iterable<string>) {
  const next = new Set(languages);
  for (const [lang, { defaults, own }] of workers) {
    const on = !next.has(lang);
    if (on === !checked.has(lang)) continue;
    // Changing them makes the worker check its files again, or clear their markers.
    defaults.setDiagnosticsOptions(on ? own : { ...own, ...NO_CHECKS });
  }
  checked = next;
}

/** Forgets the worker's settings; for tests. */
export function resetWorkerFallback() {
  workers.clear();
  checked = new Set();
  served = () => false;
}
