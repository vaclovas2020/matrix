// Runs against the real Monaco, with a stand-in for the client. The providers are taken from
// the calls that register them, and asked directly.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { FS } from "../api";
import { monaco } from "../monaco-setup";
import { content } from "../test/fixtures";
import { fullCapabilities } from "../test/lsp";
import type { LanguageClient } from "./client";
import { MAX_PREVIEWS, disposePreviews, isPreview, previewModel, registerFeatures } from "./features";
import { cancelled } from "./jsonrpc";

vi.mock("../monaco-setup", async () => {
  const real = await import("monaco-editor/editor/editor.api");
  // A copy, so the tests can watch what is registered.
  return { monaco: { ...real, languages: { ...real.languages } } };
});

monaco.languages.register({ id: "go", extensions: [".go"] });

const token = { isCancellationRequested: false, onCancellationRequested: () => ({ dispose() {} }) } as monaco.CancellationToken;
const at = (lineNumber: number, column: number) => new monaco.Position(lineNumber, column);

function fakeClient(capabilities: object = fullCapabilities, answers: Record<string, unknown> = {}) {
  const request = vi.fn<(method: string, params?: unknown, token?: unknown) => Promise<unknown>>(async (method) => {
    const a = answers[method];
    if (a instanceof Error) throw a;
    return a ?? null;
  });
  const client = { spec: { name: "gopls", languages: ["go"] }, capabilities, has: vi.fn<(model: monaco.editor.ITextModel) => boolean>(() => true), request };
  return client as unknown as LanguageClient & { request: typeof request; has: typeof client.has };
}

const kinds = [
  "registerCompletionItemProvider",
  "registerHoverProvider",
  "registerSignatureHelpProvider",
  "registerDefinitionProvider",
  "registerDocumentFormattingEditProvider",
  "registerDocumentSymbolProvider",
] as const;

/** Registers the client's features; returns the providers, by kind. */
function providers(client: LanguageClient) {
  const spies = Object.fromEntries(kinds.map((k) => [k, vi.spyOn(monaco.languages, k)]));
  const sub = registerFeatures(client, "c1");
  const got = Object.fromEntries(kinds.map((k) => [k, spies[k].mock.calls[0]?.[1]])) as {
    registerCompletionItemProvider: monaco.languages.CompletionItemProvider;
    registerHoverProvider: monaco.languages.HoverProvider;
    registerSignatureHelpProvider: monaco.languages.SignatureHelpProvider;
    registerDefinitionProvider: monaco.languages.DefinitionProvider;
    registerDocumentFormattingEditProvider: monaco.languages.DocumentFormattingEditProvider;
    registerDocumentSymbolProvider: monaco.languages.DocumentSymbolProvider;
  };
  for (const s of Object.values(spies)) s.mockRestore();
  return { ...got, sub };
}

let model: monaco.editor.ITextModel;

beforeEach(() => {
  model = monaco.editor.createModel("package main\n\nfunc main() {\n\tfmt.Pri\n}\n", "go", monaco.Uri.from({ scheme: "remote", path: "/repo/main.go" }));
});

afterEach(() => {
  disposePreviews();
  for (const m of monaco.editor.getModels()) m.dispose();
});

describe("registering", () => {
  it("registers what the server offers, and takes it away again", () => {
    const p = providers(fakeClient());
    for (const k of kinds) expect(p[k]).toBeDefined();
    expect(p.registerCompletionItemProvider.triggerCharacters).toEqual(["."]);
    expect(p.registerSignatureHelpProvider.signatureHelpTriggerCharacters).toEqual(["("]);
    expect(p.registerSignatureHelpProvider.signatureHelpRetriggerCharacters).toEqual([","]);
    p.sub.dispose();
    p.sub.dispose();
  });

  it("registers nothing for a server that offers nothing", () => {
    const p = providers(fakeClient({}));
    for (const k of kinds) expect(p[k]).toBeUndefined();
    const q = providers(fakeClient(null as never));
    expect(q.registerHoverProvider).toBeUndefined();
  });
});

describe("asking", () => {
  it("answers nothing for files the server doesn't have", async () => {
    const client = fakeClient();
    client.has.mockReturnValue(false);
    const p = providers(client);
    const ctx = { triggerKind: 0 } as monaco.languages.CompletionContext;
    expect(await p.registerCompletionItemProvider.provideCompletionItems(model, at(4, 9), ctx, token)).toBeNull();
    expect(await p.registerHoverProvider.provideHover(model, at(1, 1), token)).toBeNull();
    expect(await p.registerSignatureHelpProvider.provideSignatureHelp(model, at(1, 1), token, { triggerKind: 1, isRetrigger: false })).toBeNull();
    expect(await p.registerDefinitionProvider.provideDefinition(model, at(1, 1), token)).toBeNull();
    expect(await p.registerDocumentFormattingEditProvider.provideDocumentFormattingEdits(model, { tabSize: 4, insertSpaces: false }, token)).toBeNull();
    expect(await p.registerDocumentSymbolProvider.provideDocumentSymbols(model, token)).toBeNull();
    expect(client.request).not.toHaveBeenCalled();
  });

  it("completes, with the word at the cursor as the range", async () => {
    const client = fakeClient(fullCapabilities, {
      "textDocument/completion": { isIncomplete: true, items: [{ label: "Println", kind: 3 }], itemDefaults: { commitCharacters: ["("] } },
    });
    const p = providers(client).registerCompletionItemProvider;
    const list = await p.provideCompletionItems(model, at(4, 9), { triggerKind: 1, triggerCharacter: "." }, token);
    expect(client.request).toHaveBeenCalledWith(
      "textDocument/completion",
      { textDocument: { uri: "file:///repo/main.go" }, position: { line: 3, character: 8 }, context: { triggerKind: 2, triggerCharacter: "." } },
      token,
    );
    expect(list).toMatchObject({ incomplete: true, suggestions: [{ label: "Println", commitCharacters: ["("], range: { startLineNumber: 4, startColumn: 6, endColumn: 9 } }] });

    client.request.mockResolvedValueOnce([{ label: "x" }]);
    const plain = await p.provideCompletionItems(model, at(4, 9), { triggerKind: monaco.languages.CompletionTriggerKind.TriggerForIncompleteCompletions }, token);
    expect(client.request.mock.calls[1][1]).toMatchObject({ context: { triggerKind: 3 } });
    expect(plain).toMatchObject({ incomplete: false, suggestions: [{ label: "x" }] });

    await p.provideCompletionItems(model, at(4, 9), { triggerKind: monaco.languages.CompletionTriggerKind.Invoke }, token);
    expect(client.request.mock.calls[2][1]).toMatchObject({ context: { triggerKind: 1 } });
    client.request.mockResolvedValueOnce(null);
    expect(await p.provideCompletionItems(model, at(4, 9), { triggerKind: 0 }, token)).toBeNull();
  });

  it("resolves completions when the server can", async () => {
    const client = fakeClient(fullCapabilities, { "completionItem/resolve": { label: "Println", documentation: "prints" } });
    const p = providers(client).registerCompletionItemProvider;
    const item = { label: "Println", insertText: "Println", range: new monaco.Range(1, 1, 1, 1), kind: 1, lspItem: { label: "Println" } };
    expect(await p.resolveCompletionItem!(item, token)).toMatchObject({ documentation: "prints" });
    client.request.mockResolvedValueOnce(null);
    expect(await p.resolveCompletionItem!(item, token)).toBe(item);
    expect(providers(fakeClient({ completionProvider: {} })).registerCompletionItemProvider.resolveCompletionItem).toBeUndefined();
  });

  it("answers hovers, signatures, formatting and the outline", async () => {
    const client = fakeClient(fullCapabilities, {
      "textDocument/hover": { contents: { kind: "markdown", value: "func main()" } },
      "textDocument/signatureHelp": { signatures: [{ label: "Println(a ...any)" }] },
      "textDocument/formatting": [{ range: { start: { line: 3, character: 0 }, end: { line: 3, character: 1 } }, newText: "\t" }],
      "textDocument/documentSymbol": [{ name: "main", kind: 12, range: { start: { line: 2, character: 0 }, end: { line: 4, character: 1 } }, selectionRange: { start: { line: 2, character: 5 }, end: { line: 2, character: 9 } } }],
    });
    const p = providers(client);
    expect(await p.registerHoverProvider.provideHover(model, at(3, 7), token)).toEqual({ contents: [{ value: "func main()" }] });
    const help = await p.registerSignatureHelpProvider.provideSignatureHelp(model, at(4, 9), token, { triggerKind: 2, triggerCharacter: "(", isRetrigger: false });
    expect(help?.value.signatures[0].label).toBe("Println(a ...any)");
    expect(client.request.mock.calls[1][1]).toMatchObject({ context: { triggerKind: 2, triggerCharacter: "(", isRetrigger: false } });
    expect(await p.registerDocumentFormattingEditProvider.provideDocumentFormattingEdits(model, { tabSize: 4, insertSpaces: false }, token)).toEqual([
      { range: { startLineNumber: 4, startColumn: 1, endLineNumber: 4, endColumn: 2 }, text: "\t" },
    ]);
    expect(client.request.mock.calls[2][1]).toMatchObject({ options: { tabSize: 4, insertSpaces: false } });
    expect(await p.registerDocumentSymbolProvider.provideDocumentSymbols(model, token)).toMatchObject([{ name: "main", kind: monaco.languages.SymbolKind.Function }]);
    client.request.mockResolvedValue(null);
    expect(await p.registerDocumentFormattingEditProvider.provideDocumentFormattingEdits(model, { tabSize: 4, insertSpaces: false }, token)).toBeNull();
  });

  it("answers nothing when the server fails, and keeps quiet about cancelling", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const client = fakeClient(fullCapabilities, { "textDocument/hover": new Error("boom") });
    const p = providers(client);
    expect(await p.registerHoverProvider.provideHover(model, at(1, 1), token)).toBeNull();
    expect(warn).toHaveBeenCalledOnce();
    client.request.mockRejectedValueOnce(cancelled());
    expect(await p.registerHoverProvider.provideHover(model, at(1, 1), token)).toBeNull();
    expect(warn).toHaveBeenCalledOnce();
  });
});

describe("definitions", () => {
  const loc = (path: string, line: number) => ({ uri: `file://${path}`, range: { start: { line, character: 5 }, end: { line, character: 9 } } });

  it("points into open files and previews of others", async () => {
    vi.mocked(FS.ReadFile).mockImplementation((async (_conn: string, path: string) => {
      if (path === "/go/src/fmt/print.go") return content("package fmt\n\nfunc Println() {}\n");
      if (path === "/bin/tool") return content("", { binary: true });
      throw new Error("no such file");
    }) as unknown as typeof FS.ReadFile);
    const client = fakeClient(fullCapabilities, {
      "textDocument/definition": [loc("/repo/main.go", 2), loc("/go/src/fmt/print.go", 2), loc("/bin/tool", 0), loc("/gone.go", 0)],
    });
    const links = (await providers(client).registerDefinitionProvider.provideDefinition(model, at(4, 6), token)) as monaco.languages.LocationLink[];
    expect(links.map((l) => l.uri.toString())).toEqual(["remote:/repo/main.go", "remote:/go/src/fmt/print.go"]);
    expect(FS.ReadFile).toHaveBeenCalledWith("c1", "/go/src/fmt/print.go");
    const preview = monaco.editor.getModel(links[1].uri)!;
    expect(preview.getValue()).toBe("package fmt\n\nfunc Println() {}\n");
    expect(isPreview(preview)).toBe(true);
    expect(isPreview(model)).toBe(false);
  });
});

describe("previews", () => {
  it("keeps a few, and lets go of them all", async () => {
    vi.mocked(FS.ReadFile).mockImplementation((async (_conn: string, path: string) => content(path)) as unknown as typeof FS.ReadFile);
    for (let i = 0; i <= MAX_PREVIEWS; i++) expect(await previewModel("c1", `/f${i}.go`)).toBe(true);
    const uri = (i: number) => monaco.Uri.from({ scheme: "remote", path: `/f${i}.go` });
    expect(monaco.editor.getModel(uri(0))).toBeNull();
    expect(monaco.editor.getModel(uri(MAX_PREVIEWS))).not.toBeNull();
    // An open file's model is used as it is.
    expect(await previewModel("c1", "/repo/main.go")).toBe(true);
    expect(FS.ReadFile).toHaveBeenCalledTimes(MAX_PREVIEWS + 1);
    disposePreviews();
    expect(monaco.editor.getModel(uri(MAX_PREVIEWS))).toBeNull();
    expect(monaco.editor.getModel(model.uri)).toBe(model);
  });

  it("uses a model made while the file was read", async () => {
    let made!: monaco.editor.ITextModel;
    vi.mocked(FS.ReadFile).mockImplementation((async (_conn: string, path: string) => {
      made = monaco.editor.createModel("open now", undefined, monaco.Uri.from({ scheme: "remote", path }));
      return content("old");
    }) as unknown as typeof FS.ReadFile);
    expect(await previewModel("c1", "/x.go")).toBe(true);
    expect(isPreview(made)).toBe(false);
    expect(made.getValue()).toBe("open now");
  });
});
