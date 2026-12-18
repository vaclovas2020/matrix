// Translations between the Language Server Protocol and Monaco. LSP counts lines and
// characters from 0, Monaco from 1; both count characters in UTF-16 code units, as the
// client asks for. Kinds of completions and symbols are numbered differently, and LSP's
// markdown comes in a few shapes.
import type * as lsp from "vscode-languageserver-protocol";
import { monaco } from "../monaco-setup";

// ---------- addresses ----------

/** The LSP address of a file: file:// and its path, which is right on this Mac and on a host. */
export const fileUri = (path: string) => monaco.Uri.file(path).toString();

/** The path of an LSP address; null if it isn't a file. */
export function uriPath(uri: string): string | null {
  const u = monaco.Uri.parse(uri);
  return u.scheme === "file" ? u.path : null;
}

/** Where a model of an open file is kept (see buffers.ts). */
export const modelUri = (path: string) => monaco.Uri.from({ scheme: "remote", path });

// ---------- positions ----------

export const toPosition = (p: monaco.IPosition): lsp.Position => ({ line: p.lineNumber - 1, character: p.column - 1 });

export const fromRange = (r: lsp.Range): monaco.IRange => ({
  startLineNumber: r.start.line + 1,
  startColumn: r.start.character + 1,
  endLineNumber: r.end.line + 1,
  endColumn: r.end.character + 1,
});

export const toRange = (r: monaco.IRange): lsp.Range => ({
  start: { line: r.startLineNumber - 1, character: r.startColumn - 1 },
  end: { line: r.endLineNumber - 1, character: r.endColumn - 1 },
});

// ---------- markdown ----------

type Documentation = string | lsp.MarkupContent | lsp.MarkedString | lsp.MarkedString[] | undefined | null;

/** Text that may be markdown, as Monaco shows it; plain text is shown as it is. */
export function markdown(doc: Documentation): monaco.IMarkdownString[] {
  if (doc === undefined || doc === null) return [];
  if (Array.isArray(doc)) return doc.flatMap(markdown);
  if (typeof doc === "string") return doc ? [{ value: doc }] : [];
  if ("kind" in doc) {
    if (!doc.value) return [];
    return [{ value: doc.kind === "markdown" ? doc.value : codeBlock("", doc.value) }];
  }
  // A MarkedString with a language is code in that language.
  return doc.value ? [{ value: codeBlock(doc.language, doc.value) }] : [];
}

/** A fenced block that holds text, also text with backticks in it. */
function codeBlock(language: string, text: string) {
  const longest = Math.max(2, ...(text.match(/`+/g) ?? []).map((m) => m.length));
  const fence = "`".repeat(longest + 1);
  return `${fence}${language}\n${text}\n${fence}`;
}

/** Documentation of a completion or signature, as one piece. */
function documentation(doc: string | lsp.MarkupContent | undefined): string | monaco.IMarkdownString | undefined {
  if (doc === undefined || typeof doc === "string") return doc || undefined;
  return markdown(doc)[0];
}

// ---------- diagnostics ----------

const severities: Record<number, () => monaco.MarkerSeverity> = {
  1: () => monaco.MarkerSeverity.Error,
  2: () => monaco.MarkerSeverity.Warning,
  3: () => monaco.MarkerSeverity.Info,
  4: () => monaco.MarkerSeverity.Hint,
};

export function toMarker(d: lsp.Diagnostic): monaco.editor.IMarkerData {
  const code = typeof d.code === "number" || typeof d.code === "string" ? String(d.code) : undefined;
  const marker: monaco.editor.IMarkerData = {
    ...fromRange(d.range),
    message: typeof d.message === "string" ? d.message : d.message.value,
    severity: (severities[d.severity ?? 1] ?? severities[1])(),
    source: d.source,
  };
  if (code) marker.code = d.codeDescription ? { value: code, target: monaco.Uri.parse(d.codeDescription.href) } : code;
  const tags = (d.tags ?? []).filter((t) => t === 1 || t === 2) as monaco.MarkerTag[];
  if (tags.length) marker.tags = tags;
  return marker;
}

/** The errors and warnings among diagnostics. */
export function countProblems(list: readonly lsp.Diagnostic[]) {
  let errors = 0;
  let warnings = 0;
  for (const d of list) {
    const s = d.severity ?? 1;
    if (s === 1) errors++;
    else if (s === 2) warnings++;
  }
  return { errors, warnings };
}

// ---------- completion ----------

/** LSP's completion kinds by number, named as Monaco names them. */
const completionKinds = [
  "",
  "Text",
  "Method",
  "Function",
  "Constructor",
  "Field",
  "Variable",
  "Class",
  "Interface",
  "Module",
  "Property",
  "Unit",
  "Value",
  "Enum",
  "Keyword",
  "Snippet",
  "Color",
  "File",
  "Reference",
  "Folder",
  "EnumMember",
  "Constant",
  "Struct",
  "Event",
  "Operator",
  "TypeParameter",
] as const;

export function completionKind(kind: lsp.CompletionItemKind | undefined): monaco.languages.CompletionItemKind {
  const name = completionKinds[kind ?? 0] || "Property";
  return monaco.languages.CompletionItemKind[name as keyof typeof monaco.languages.CompletionItemKind];
}

/** A completion, with the server's own item kept for completionItem/resolve. */
export type Completion = monaco.languages.CompletionItem & { lspItem: lsp.CompletionItem };

/** `defaultRange` is where the word at the cursor is, which a completion without an edit replaces. */
export function toCompletion(item: lsp.CompletionItem, defaultRange: monaco.IRange, defaults?: lsp.CompletionList["itemDefaults"]): Completion {
  const edit = item.textEdit;
  let range: monaco.IRange | monaco.languages.CompletionItemRanges = defaultRange;
  const editRange = edit ? edit : defaults?.editRange;
  if (editRange) {
    if ("insert" in editRange) range = { insert: fromRange(editRange.insert), replace: fromRange(editRange.replace) };
    else range = fromRange("range" in editRange ? editRange.range : editRange);
  }
  const format = item.insertTextFormat ?? defaults?.insertTextFormat;
  const c: Completion = {
    label: item.labelDetails ? { label: item.label, detail: item.labelDetails.detail, description: item.labelDetails.description } : item.label,
    kind: completionKind(item.kind),
    insertText: edit?.newText ?? item.insertText ?? item.textEditText ?? item.label,
    range,
    lspItem: item,
  };
  if (format === 2) c.insertTextRules = monaco.languages.CompletionItemInsertTextRule.InsertAsSnippet;
  if (item.detail) c.detail = item.detail;
  const doc = documentation(item.documentation);
  if (doc) c.documentation = doc;
  if (item.sortText) c.sortText = item.sortText;
  if (item.filterText) c.filterText = item.filterText;
  if (item.preselect) c.preselect = true;
  const commit = item.commitCharacters ?? defaults?.commitCharacters;
  if (commit) c.commitCharacters = commit;
  if (item.additionalTextEdits?.length) c.additionalTextEdits = item.additionalTextEdits.map(toTextEdit);
  if (item.tags?.includes(1) || item.deprecated) c.tags = [monaco.languages.CompletionItemTag.Deprecated];
  return c;
}

/** Copies what completionItem/resolve added to a completion. */
export function resolved(c: Completion, item: lsp.CompletionItem): Completion {
  const doc = documentation(item.documentation);
  return {
    ...c,
    detail: item.detail ?? c.detail,
    documentation: doc ?? c.documentation,
    additionalTextEdits: item.additionalTextEdits?.length ? item.additionalTextEdits.map(toTextEdit) : c.additionalTextEdits,
    lspItem: item,
  };
}

// ---------- hover and signatures ----------

export function toHover(h: lsp.Hover | null): monaco.languages.Hover | null {
  if (!h) return null;
  const contents = markdown(h.contents);
  if (!contents.length) return null;
  return h.range ? { contents, range: fromRange(h.range) } : { contents };
}

export function toSignatureHelp(h: lsp.SignatureHelp | null): monaco.languages.SignatureHelpResult | null {
  if (!h?.signatures.length) return null;
  return {
    value: {
      activeSignature: h.activeSignature ?? 0,
      activeParameter: h.activeParameter ?? h.signatures[h.activeSignature ?? 0]?.activeParameter ?? 0,
      signatures: h.signatures.map((s) => ({
        label: s.label,
        documentation: documentation(s.documentation),
        parameters: (s.parameters ?? []).map((p) => ({ label: p.label, documentation: documentation(p.documentation) })),
        ...(s.activeParameter !== undefined && s.activeParameter !== null && { activeParameter: s.activeParameter }),
      })),
    },
    dispose() {},
  };
}

// ---------- edits and locations ----------

export const toTextEdit = (e: lsp.TextEdit): monaco.languages.TextEdit => ({ range: fromRange(e.range), text: e.newText });

/** A place a definition points to: the file's path and the range there. */
export interface Target {
  path: string;
  range: monaco.IRange;
  selection: monaco.IRange;
  origin?: monaco.IRange;
}

/** The places a definition answer points to, in files. */
export function toTargets(result: lsp.Definition | lsp.LocationLink[] | null): Target[] {
  if (!result) return [];
  const list = Array.isArray(result) ? result : [result];
  const targets: Target[] = [];
  for (const l of list) {
    const link = "targetUri" in l;
    const path = uriPath(link ? l.targetUri : l.uri);
    if (path === null) continue;
    if (link) {
      targets.push({
        path,
        range: fromRange(l.targetRange),
        selection: fromRange(l.targetSelectionRange),
        ...(l.originSelectionRange && { origin: fromRange(l.originSelectionRange) }),
      });
    } else targets.push({ path, range: fromRange(l.range), selection: fromRange(l.range) });
  }
  return targets;
}

/** Monaco's links to the places, in the models that hold them. */
export const toLinks = (targets: Target[]): monaco.languages.LocationLink[] =>
  targets.map((t) => ({
    uri: modelUri(t.path),
    range: t.range,
    targetSelectionRange: t.selection,
    ...(t.origin && { originSelectionRange: t.origin }),
  }));

// ---------- symbols ----------

/** LSP's symbol kinds are Monaco's, counted from 1 rather than 0. */
const symbolKind = (k: lsp.SymbolKind) => (k - 1) as monaco.languages.SymbolKind;

const symbolTags = (tags: readonly number[] | undefined, deprecated: boolean | undefined) =>
  (tags?.includes(1) || deprecated ? [1] : []) as monaco.languages.SymbolTag[];

export function toSymbols(result: lsp.DocumentSymbol[] | lsp.SymbolInformation[] | null): monaco.languages.DocumentSymbol[] {
  if (!result) return [];
  return result.map((s): monaco.languages.DocumentSymbol => {
    if ("location" in s) {
      const range = fromRange(s.location.range);
      return { name: s.name, detail: "", kind: symbolKind(s.kind), tags: symbolTags(s.tags, s.deprecated), range, selectionRange: range, containerName: s.containerName };
    }
    return {
      name: s.name,
      detail: s.detail ?? "",
      kind: symbolKind(s.kind),
      tags: symbolTags(s.tags, s.deprecated),
      range: fromRange(s.range),
      selectionRange: fromRange(s.selectionRange),
      children: s.children ? toSymbols(s.children) : undefined,
    };
  });
}
