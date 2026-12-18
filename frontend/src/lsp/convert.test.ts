// Runs against the real Monaco, whose enums the translations use.
import { describe, expect, it, vi } from "vitest";
import { monaco } from "../monaco-setup";
import {
  completionKind,
  countProblems,
  fileUri,
  fromRange,
  markdown,
  modelUri,
  resolved,
  toCompletion,
  toHover,
  toLinks,
  toMarker,
  toPosition,
  toRange,
  toSignatureHelp,
  toSymbols,
  toTargets,
  toTextEdit,
  uriPath,
} from "./convert";

vi.mock("../monaco-setup", async () => ({ monaco: await import("monaco-editor/editor/editor.api") }));

const range = (sl: number, sc: number, el: number, ec: number) => ({ start: { line: sl, character: sc }, end: { line: el, character: ec } });
const mrange = (sl: number, sc: number, el: number, ec: number) => ({ startLineNumber: sl, startColumn: sc, endLineNumber: el, endColumn: ec });

describe("addresses", () => {
  it("names files by file:// addresses and back", () => {
    expect(fileUri("/home/me/my project/a.go")).toBe("file:///home/me/my%20project/a.go");
    expect(uriPath("file:///home/me/my%20project/a.go")).toBe("/home/me/my project/a.go");
    expect(uriPath("https://pkg.go.dev/fmt")).toBeNull();
    expect(modelUri("/a b.go").toString()).toBe("remote:/a%20b.go");
  });
});

describe("positions", () => {
  it("counts from 0 in LSP and from 1 in Monaco", () => {
    expect(toPosition({ lineNumber: 1, column: 1 })).toEqual({ line: 0, character: 0 });
    expect(fromRange(range(0, 2, 3, 4))).toEqual(mrange(1, 3, 4, 5));
    expect(toRange(mrange(1, 3, 4, 5))).toEqual(range(0, 2, 3, 4));
  });
});

describe("markdown", () => {
  it("takes every shape LSP sends", () => {
    expect(markdown(undefined)).toEqual([]);
    expect(markdown(null)).toEqual([]);
    expect(markdown("")).toEqual([]);
    expect(markdown("plain")).toEqual([{ value: "plain" }]);
    expect(markdown({ kind: "markdown", value: "**b**" })).toEqual([{ value: "**b**" }]);
    expect(markdown({ kind: "markdown", value: "" })).toEqual([]);
    expect(markdown({ kind: "plaintext", value: "a*b" })).toEqual([{ value: "```\na*b\n```" }]);
    expect(markdown({ language: "go", value: "func F()" })).toEqual([{ value: "```go\nfunc F()\n```" }]);
    expect(markdown({ language: "go", value: "" })).toEqual([]);
    expect(markdown(["a", { language: "go", value: "x := `y`" }])).toEqual([{ value: "a" }, { value: "```go\nx := `y`\n```" }]);
    // A fence longer than any run of backticks in the text.
    expect(markdown({ kind: "plaintext", value: "````" })[0].value).toBe("`````\n````\n`````");
  });
});

describe("diagnostics", () => {
  it("become markers", () => {
    expect(toMarker({ range: range(0, 0, 0, 3), message: "undefined: x", severity: 1, source: "compiler", code: "UndeclaredName" })).toEqual({
      ...mrange(1, 1, 1, 4),
      message: "undefined: x",
      severity: monaco.MarkerSeverity.Error,
      source: "compiler",
      code: "UndeclaredName",
    });
    const m = toMarker({
      range: range(1, 0, 1, 1),
      message: { kind: "markdown", value: "unused" },
      severity: 4,
      code: 7,
      codeDescription: { href: "https://example.com/7" },
      tags: [1, 2, 3 as never],
    });
    expect(m.severity).toBe(monaco.MarkerSeverity.Hint);
    expect(m.message).toBe("unused");
    expect(m.code).toEqual({ value: "7", target: monaco.Uri.parse("https://example.com/7") });
    expect(m.tags).toEqual([1, 2]);
    expect(toMarker({ range: range(0, 0, 0, 0), message: "?" }).severity).toBe(monaco.MarkerSeverity.Error);
    expect(toMarker({ range: range(0, 0, 0, 0), message: "?", severity: 2 }).severity).toBe(monaco.MarkerSeverity.Warning);
    expect(toMarker({ range: range(0, 0, 0, 0), message: "?", severity: 3 }).severity).toBe(monaco.MarkerSeverity.Info);
    expect(toMarker({ range: range(0, 0, 0, 0), message: "?", severity: 9 as never }).severity).toBe(monaco.MarkerSeverity.Error);
  });

  it("are counted as errors and warnings", () => {
    const d = (severity?: 1 | 2 | 3 | 4) => ({ range: range(0, 0, 0, 0), message: "", severity });
    expect(countProblems([d(1), d(), d(2), d(3), d(4), d(2)])).toEqual({ errors: 2, warnings: 2 });
  });
});

describe("completion", () => {
  const word = mrange(3, 5, 3, 7);

  it("maps kinds by name", () => {
    const K = monaco.languages.CompletionItemKind;
    expect(completionKind(3)).toBe(K.Function);
    expect(completionKind(22)).toBe(K.Struct);
    expect(completionKind(14)).toBe(K.Keyword);
    expect(completionKind(undefined)).toBe(K.Property);
  });

  it("replaces the word at the cursor by default", () => {
    const c = toCompletion({ label: "Println", kind: 3, detail: "func(a ...any)", documentation: "prints", sortText: "1", filterText: "Println", preselect: true }, word);
    expect(c).toMatchObject({ label: "Println", insertText: "Println", range: word, detail: "func(a ...any)", documentation: "prints", sortText: "1", filterText: "Println", preselect: true });
    expect(c.insertTextRules).toBeUndefined();
    expect(c.lspItem.label).toBe("Println");
  });

  it("takes the server's edit, snippets and extra edits", () => {
    const c = toCompletion(
      {
        label: "fmt",
        labelDetails: { detail: "()", description: "package" },
        insertTextFormat: 2,
        textEdit: { range: range(2, 4, 2, 6), newText: "fmt.$0" },
        additionalTextEdits: [{ range: range(0, 0, 0, 0), newText: 'import "fmt"\n' }],
        commitCharacters: ["."],
        documentation: { kind: "markdown", value: "**fmt**" },
        tags: [1],
      },
      word,
    );
    expect(c).toMatchObject({
      label: { label: "fmt", detail: "()", description: "package" },
      insertText: "fmt.$0",
      range: mrange(3, 5, 3, 7),
      insertTextRules: monaco.languages.CompletionItemInsertTextRule.InsertAsSnippet,
      additionalTextEdits: [{ range: mrange(1, 1, 1, 1), text: 'import "fmt"\n' }],
      commitCharacters: ["."],
      documentation: { value: "**fmt**" },
      tags: [monaco.languages.CompletionItemTag.Deprecated],
    });
  });

  it("takes insert and replace ranges, and the list's defaults", () => {
    const c = toCompletion({ label: "a", textEdit: { insert: range(0, 0, 0, 1), replace: range(0, 0, 0, 2), newText: "ab" } }, word);
    expect(c.range).toEqual({ insert: mrange(1, 1, 1, 2), replace: mrange(1, 1, 1, 3) });
    const d = toCompletion({ label: "b", insertText: "bb", deprecated: true }, word, { editRange: range(1, 1, 1, 2), insertTextFormat: 2, commitCharacters: [";"] });
    expect(d).toMatchObject({ range: mrange(2, 2, 2, 3), insertText: "bb", commitCharacters: [";"], insertTextRules: 4 });
    const e = toCompletion({ label: "c", textEditText: "cc" }, word, { editRange: { insert: range(0, 0, 0, 1), replace: range(0, 0, 0, 1) } });
    expect(e).toMatchObject({ insertText: "cc", range: { insert: mrange(1, 1, 1, 2), replace: mrange(1, 1, 1, 2) } });
  });

  it("adds what resolving found", () => {
    const c = toCompletion({ label: "x", detail: "old" }, word);
    expect(resolved(c, { label: "x", documentation: "docs", additionalTextEdits: [{ range: range(0, 0, 0, 0), newText: "y" }] })).toMatchObject({
      detail: "old",
      documentation: "docs",
      additionalTextEdits: [{ text: "y" }],
    });
    expect(resolved(c, { label: "x", detail: "new" })).toMatchObject({ detail: "new", documentation: undefined, additionalTextEdits: undefined });
  });
});

describe("hover and signatures", () => {
  it("shows hovers with text", () => {
    expect(toHover(null)).toBeNull();
    expect(toHover({ contents: [] })).toBeNull();
    expect(toHover({ contents: { kind: "markdown", value: "x" } })).toEqual({ contents: [{ value: "x" }] });
    expect(toHover({ contents: "x", range: range(0, 0, 0, 1) })).toEqual({ contents: [{ value: "x" }], range: mrange(1, 1, 1, 2) });
  });

  it("shows signatures with their parameters", () => {
    expect(toSignatureHelp(null)).toBeNull();
    expect(toSignatureHelp({ signatures: [] })).toBeNull();
    const help = toSignatureHelp({
      signatures: [
        { label: "Println(a ...any)", documentation: { kind: "markdown", value: "prints" }, parameters: [{ label: [8, 16], documentation: "values" }], activeParameter: 0 },
        { label: "F()" },
      ],
    })!;
    help.dispose();
    expect(help.value).toEqual({
      activeSignature: 0,
      activeParameter: 0,
      signatures: [
        { label: "Println(a ...any)", documentation: { value: "prints" }, parameters: [{ label: [8, 16], documentation: "values" }], activeParameter: 0 },
        { label: "F()", documentation: undefined, parameters: [] },
      ],
    });
    expect(toSignatureHelp({ signatures: [{ label: "F(a, b)", activeParameter: 1 }], activeSignature: 0 })!.value.activeParameter).toBe(1);
    expect(toSignatureHelp({ signatures: [{ label: "F(a, b)" }], activeParameter: 1 })!.value.activeParameter).toBe(1);
  });
});

describe("edits and places", () => {
  it("translates edits", () => {
    expect(toTextEdit({ range: range(0, 0, 0, 1), newText: "x" })).toEqual({ range: mrange(1, 1, 1, 2), text: "x" });
  });

  it("finds the places a definition points to", () => {
    expect(toTargets(null)).toEqual([]);
    expect(toTargets({ uri: "file:///a.go", range: range(1, 0, 1, 3) })).toEqual([{ path: "/a.go", range: mrange(2, 1, 2, 4), selection: mrange(2, 1, 2, 4) }]);
    const targets = toTargets([
      { targetUri: "file:///b.go", targetRange: range(0, 0, 5, 0), targetSelectionRange: range(0, 5, 0, 6), originSelectionRange: range(9, 0, 9, 1) },
      { targetUri: "file:///c.go", targetRange: range(0, 0, 1, 0), targetSelectionRange: range(0, 0, 0, 1) },
      { targetUri: "untitled:x", targetRange: range(0, 0, 0, 0), targetSelectionRange: range(0, 0, 0, 0) },
    ]);
    expect(targets).toEqual([
      { path: "/b.go", range: mrange(1, 1, 6, 1), selection: mrange(1, 6, 1, 7), origin: mrange(10, 1, 10, 2) },
      { path: "/c.go", range: mrange(1, 1, 2, 1), selection: mrange(1, 1, 1, 2) },
    ]);
    const links = toLinks(targets);
    expect(links[0].uri.toString()).toBe("remote:/b.go");
    expect(links[0]).toMatchObject({ range: mrange(1, 1, 6, 1), targetSelectionRange: mrange(1, 6, 1, 7), originSelectionRange: mrange(10, 1, 10, 2) });
    expect(links[1].originSelectionRange).toBeUndefined();
  });
});

describe("symbols", () => {
  it("takes the outline as a tree", () => {
    expect(toSymbols(null)).toEqual([]);
    const [s] = toSymbols([
      {
        name: "Server",
        kind: 23,
        range: range(0, 0, 9, 1),
        selectionRange: range(0, 5, 0, 11),
        children: [{ name: "Start", detail: "func()", kind: 6, range: range(2, 0, 4, 1), selectionRange: range(2, 0, 2, 5), deprecated: true }],
      },
    ]);
    expect(s).toMatchObject({ name: "Server", detail: "", kind: monaco.languages.SymbolKind.Struct, tags: [], range: mrange(1, 1, 10, 2), selectionRange: mrange(1, 6, 1, 12) });
    expect(s.children![0]).toMatchObject({ name: "Start", detail: "func()", kind: monaco.languages.SymbolKind.Method, tags: [monaco.languages.SymbolTag.Deprecated] });
  });

  it("takes flat symbol lists", () => {
    const [s] = toSymbols([{ name: "x", kind: 13, location: { uri: "file:///a.go", range: range(0, 0, 0, 1) }, containerName: "main", tags: [1] }]);
    expect(s).toEqual({ name: "x", detail: "", kind: monaco.languages.SymbolKind.Variable, tags: [1], range: mrange(1, 1, 1, 2), selectionRange: mrange(1, 1, 1, 2), containerName: "main" });
  });
});
