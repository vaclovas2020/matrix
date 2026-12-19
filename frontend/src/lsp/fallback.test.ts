import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type * as Monaco from "monaco-editor";
import { installWorkerFallback, resetWorkerFallback, setCheckedLanguages, setServed, type Capability } from "./fallback";

type Options = Monaco.typescript.DiagnosticsOptions;

/** Monaco's languages API as far as the fallback uses it: each register function keeps what it is given. */
function fakeLanguages() {
  const registered: { fn: string; selector: unknown; provider: any }[] = [];
  const fns = ["registerCompletionItemProvider", "registerHoverProvider", "registerSignatureHelpProvider", "registerDefinitionProvider", "registerDocumentSymbolProvider", "registerRenameProvider"];
  const api: Record<string, unknown> = {};
  for (const fn of fns)
    api[fn] = vi.fn<(selector: unknown, provider: unknown) => Monaco.IDisposable>(function (this: unknown, selector, provider) {
      expect(this).toBe(api);
      registered.push({ fn, selector, provider });
      return { dispose() {} };
    });
  return { api: api as unknown as typeof Monaco.languages, registered, call: (fn: string, selector: unknown, provider: object) => (api[fn] as (s: unknown, p: object) => unknown)(selector, provider) };
}

function fakeDefaults(own: Options) {
  let options = own;
  return {
    getDiagnosticsOptions: () => options,
    setDiagnosticsOptions: vi.fn<(o: Options) => void>((o) => {
      options = o;
    }),
  };
}

const model = (path: string) => ({ uri: { path } }) as unknown as Monaco.editor.ITextModel;

afterEach(resetWorkerFallback);

describe("the worker's providers", () => {
  let langs: ReturnType<typeof fakeLanguages>;
  /** The models and capabilities a server answers for. */
  let byServer: Set<string>;

  beforeEach(() => {
    langs = fakeLanguages();
    byServer = new Set();
    installWorkerFallback(langs.api, {});
    setServed((m: Monaco.editor.ITextModel, c: Capability) => byServer.has(`${m.uri.path} ${c}`));
  });

  it("answer for a file until a server answers for it with the same feature", () => {
    class Adapter {
      triggerCharacters = ["."];
      constructor(private answer: string) {}
      provideCompletionItems(m: Monaco.editor.ITextModel, extra: number) {
        return `${this.answer} ${m.uri.path} ${extra}`;
      }
    }
    langs.call("registerCompletionItemProvider", "typescript", new Adapter("worker"));
    const { provider } = langs.registered[0];
    expect(provider.triggerCharacters).toEqual(["."]);
    expect(provider.provideCompletionItems(model("/a.ts"), 1)).toBe("worker /a.ts 1");

    byServer.add("/a.ts completionProvider");
    expect(provider.provideCompletionItems(model("/a.ts"), 1)).toBeNull();
    expect(provider.provideCompletionItems(model("/b.ts"), 2)).toBe("worker /b.ts 2");

    byServer.add("/b.ts hoverProvider");
    expect(provider.provideCompletionItems(model("/b.ts"), 2)).toBe("worker /b.ts 2");

    byServer.clear();
    expect(provider.provideCompletionItems(model("/a.ts"), 3)).toBe("worker /a.ts 3");
  });

  it("ask about the capability each one stands for", () => {
    const asked: Capability[] = [];
    setServed((_m, c) => {
      asked.push(c);
      return true;
    });
    const calls: [string, string][] = [
      ["registerCompletionItemProvider", "provideCompletionItems"],
      ["registerHoverProvider", "provideHover"],
      ["registerSignatureHelpProvider", "provideSignatureHelp"],
      ["registerDefinitionProvider", "provideDefinition"],
      ["registerDocumentSymbolProvider", "provideDocumentSymbols"],
    ];
    for (const [fn, method] of calls) {
      langs.call(fn, "javascript", { [method]: () => "worker" });
      expect(langs.registered[langs.registered.length - 1].provider[method](model("/a.js"))).toBeNull();
    }
    expect(asked).toEqual(["completionProvider", "hoverProvider", "signatureHelpProvider", "definitionProvider", "documentSymbolProvider"]);
  });

  it("leave other providers and other languages alone", () => {
    byServer.add("/a.ts completionProvider").add("/a.ts definitionProvider");
    const plugin = { provideCompletionItems: () => "server" };
    const other = { provideCompletionItems: () => "go" };
    const rename = { provideRenameEdits: () => "rename" };
    const odd = { provideHover: 3 };
    langs.call("registerCompletionItemProvider", ["typescript", "javascript"], plugin);
    langs.call("registerCompletionItemProvider", "go", other);
    langs.call("registerRenameProvider", "typescript", rename);
    langs.call("registerHoverProvider", "typescript", odd);
    expect(langs.registered.map((r) => r.provider)).toEqual([plugin, other, rename, odd]);
  });
});

describe("the worker's checks", () => {
  const own: Options = { noSemanticValidation: true, noSyntaxValidation: false };
  const off: Options = { noSemanticValidation: true, noSyntaxValidation: true, noSuggestionDiagnostics: true };

  it("stop while a server checks the language, and come back when none does", () => {
    const ts = fakeDefaults(own);
    const js = fakeDefaults(own);
    installWorkerFallback(fakeLanguages().api, { typescript: ts, javascript: js });

    setCheckedLanguages(["go"]);
    expect(ts.setDiagnosticsOptions).not.toHaveBeenCalled();

    setCheckedLanguages(["go", "typescript", "javascript"]);
    expect(ts.setDiagnosticsOptions).toHaveBeenLastCalledWith(off);
    expect(js.setDiagnosticsOptions).toHaveBeenLastCalledWith(off);

    // Only changes are passed on: each makes the worker check its files again.
    setCheckedLanguages(["typescript", "javascript"]);
    expect(ts.setDiagnosticsOptions).toHaveBeenCalledTimes(1);

    setCheckedLanguages(["typescript"]);
    expect(ts.setDiagnosticsOptions).toHaveBeenCalledTimes(1);
    expect(js.setDiagnosticsOptions).toHaveBeenLastCalledWith(own);

    setCheckedLanguages([]);
    expect(ts.setDiagnosticsOptions).toHaveBeenLastCalledWith(own);
    expect(ts.setDiagnosticsOptions).toHaveBeenCalledTimes(2);
  });
});
