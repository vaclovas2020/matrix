// What a running language server adds to Monaco: completion, hover, signature help, go to
// definition, Format Document and the outline. Each client registers its providers once it
// is ready, with the trigger characters its server asked for, and they go when it stops.
import type * as lsp from "vscode-languageserver-protocol";
import { FS } from "../api";
import { monaco } from "../monaco-setup";
import type { LanguageClient } from "./client";
import {
  fileUri,
  modelUri,
  resolved,
  toCompletion,
  toHover,
  toLinks,
  toPosition,
  toSignatureHelp,
  toSymbols,
  toTargets,
  toTextEdit,
  type Completion,
} from "./convert";
import { isCancelled } from "./jsonrpc";

const doc = (model: monaco.editor.ITextModel) => ({ uri: fileUri(model.uri.path) });

/** Answers null instead of failing: a server that can't answer shouldn't fill the console. */
async function ask<R>(p: Promise<R | null>): Promise<R | null> {
  try {
    return await p;
  } catch (e) {
    if (!isCancelled(e)) console.warn("A language server failed to answer:", e);
    return null;
  }
}

/** Registers the providers for the features the client's server offers. */
export function registerFeatures(client: LanguageClient, connId: string): monaco.IDisposable {
  const caps = client.capabilities ?? {};
  const selector = client.spec.languages;
  const subs: monaco.IDisposable[] = [];
  const L = monaco.languages;

  if (caps.completionProvider) {
    const resolve = !!caps.completionProvider.resolveProvider;
    subs.push(
      L.registerCompletionItemProvider(selector, {
        triggerCharacters: caps.completionProvider.triggerCharacters,
        async provideCompletionItems(model, position, context, token) {
          if (!client.has(model)) return null;
          const result = await ask(
            client.request<lsp.CompletionList | lsp.CompletionItem[]>(
              "textDocument/completion",
              {
                textDocument: doc(model),
                position: toPosition(position),
                context: context.triggerCharacter
                  ? { triggerKind: 2, triggerCharacter: context.triggerCharacter }
                  : { triggerKind: context.triggerKind === L.CompletionTriggerKind.TriggerForIncompleteCompletions ? 3 : 1 },
              } satisfies lsp.CompletionParams,
              token,
            ),
          );
          if (!result) return null;
          const word = model.getWordUntilPosition(position);
          const range = { startLineNumber: position.lineNumber, startColumn: word.startColumn, endLineNumber: position.lineNumber, endColumn: word.endColumn };
          const items = Array.isArray(result) ? result : result.items;
          const defaults = Array.isArray(result) ? undefined : result.itemDefaults;
          return { suggestions: items.map((i) => toCompletion(i, range, defaults)), incomplete: !Array.isArray(result) && result.isIncomplete };
        },
        ...(resolve && {
          async resolveCompletionItem(item: monaco.languages.CompletionItem, token: monaco.CancellationToken) {
            const c = item as Completion;
            const more = await ask(client.request<lsp.CompletionItem>("completionItem/resolve", c.lspItem, token));
            return more ? resolved(c, more) : item;
          },
        }),
      }),
    );
  }

  if (caps.hoverProvider) {
    subs.push(
      L.registerHoverProvider(selector, {
        async provideHover(model, position, token) {
          if (!client.has(model)) return null;
          return toHover(await ask(client.request<lsp.Hover>("textDocument/hover", { textDocument: doc(model), position: toPosition(position) }, token)));
        },
      }),
    );
  }

  if (caps.signatureHelpProvider) {
    subs.push(
      L.registerSignatureHelpProvider(selector, {
        signatureHelpTriggerCharacters: caps.signatureHelpProvider.triggerCharacters,
        signatureHelpRetriggerCharacters: caps.signatureHelpProvider.retriggerCharacters,
        async provideSignatureHelp(model, position, token, context) {
          if (!client.has(model)) return null;
          const help = await ask(
            client.request<lsp.SignatureHelp>(
              "textDocument/signatureHelp",
              {
                textDocument: doc(model),
                position: toPosition(position),
                context: { triggerKind: context.triggerKind, triggerCharacter: context.triggerCharacter, isRetrigger: context.isRetrigger },
              },
              token,
            ),
          );
          return toSignatureHelp(help);
        },
      }),
    );
  }

  if (caps.definitionProvider) {
    subs.push(
      L.registerDefinitionProvider(selector, {
        async provideDefinition(model, position, token) {
          if (!client.has(model)) return null;
          const result = await ask(
            client.request<lsp.Definition | lsp.LocationLink[]>("textDocument/definition", { textDocument: doc(model), position: toPosition(position) }, token),
          );
          // Monaco shows a place in a model, so a file that isn't open gets one to preview.
          const targets = toTargets(result);
          const shown = await Promise.all(targets.map((t) => previewModel(connId, t.path)));
          return toLinks(targets.filter((_, i) => shown[i]));
        },
      }),
    );
  }

  if (caps.documentFormattingProvider) {
    subs.push(
      L.registerDocumentFormattingEditProvider(selector, {
        displayName: client.spec.name,
        async provideDocumentFormattingEdits(model, options, token) {
          if (!client.has(model)) return null;
          const edits = await ask(
            client.request<lsp.TextEdit[]>("textDocument/formatting", { textDocument: doc(model), options: { tabSize: options.tabSize, insertSpaces: options.insertSpaces } }, token),
          );
          return edits?.map(toTextEdit) ?? null;
        },
      }),
    );
  }

  if (caps.documentSymbolProvider) {
    subs.push(
      L.registerDocumentSymbolProvider(selector, {
        displayName: client.spec.name,
        async provideDocumentSymbols(model, token) {
          if (!client.has(model)) return null;
          return toSymbols(await ask(client.request<lsp.DocumentSymbol[] | lsp.SymbolInformation[]>("textDocument/documentSymbol", { textDocument: doc(model) }, token)));
        },
      }),
    );
  }

  return { dispose: () => subs.splice(0).forEach((s) => s.dispose()) };
}

// ---------- previews of files that aren't open ----------

/** How many previews are kept; older ones are let go. */
export const MAX_PREVIEWS = 20;

/** Models made to show files that aren't open, oldest first. */
const previews: monaco.editor.ITextModel[] = [];

/**
 * Makes sure a model holds the file at `path`, for Monaco to show a definition there.
 * An open file has one; another gets a preview, read from the workspace's machine. Its
 * address is the one an open file's model has, so buffers.create replaces it when the file
 * opens. Resolves to false if the file can't be shown.
 */
export async function previewModel(connId: string, path: string): Promise<boolean> {
  const uri = modelUri(path);
  if (monaco.editor.getModel(uri)) return true;
  let content: string;
  try {
    const fc = await FS.ReadFile(connId, path);
    if (fc.binary || fc.tooLarge || fc.image) return false;
    content = fc.content;
  } catch {
    return false;
  }
  if (monaco.editor.getModel(uri)) return true; // made meanwhile
  const model = monaco.editor.createModel(content, undefined, uri);
  previews.push(model);
  model.onWillDispose(() => {
    const i = previews.indexOf(model);
    if (i >= 0) previews.splice(i, 1);
  });
  while (previews.length > MAX_PREVIEWS) previews[0].dispose();
  return true;
}

/** Whether a model is a preview rather than an open file's. */
export const isPreview = (model: monaco.editor.ITextModel) => previews.includes(model);

/** Lets go of every preview, as when the workspace changes. */
export function disposePreviews() {
  // Each one takes itself off the list.
  while (previews.length) previews[0].dispose();
}
