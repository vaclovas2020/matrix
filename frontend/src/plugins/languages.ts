// The file types plugins add: which files are in a language, by extension or name, and for a
// language Matrix doesn't know, its highlighting, brackets and comments. Monaco keeps the
// languages, so an open file changes to a language as soon as it is registered.
import type * as Monaco from "monaco-editor";
import { monaco } from "../monaco-setup";

/** Files a plugin puts in a language (see docs/plugins.md). */
export interface LanguageSpec {
  /** Monaco's id of the language: one Matrix knows, to give it more files, or a new one. */
  id: string;
  /** E.g. [".mm"]. */
  extensions?: string[];
  /** Whole names, e.g. ["Podfile"]. */
  filenames?: string[];
  /** The language's names, the one to show first. */
  aliases?: string[];
  /** How a new language is highlighted, for Monaco's Monarch. */
  tokens?: Monaco.languages.IMonarchLanguage;
  /** A new language's brackets, comments and indentation. */
  configuration?: Monaco.languages.LanguageConfiguration;
}

/** The languages only plugins gave Monaco, which never forgets one. */
const added = new Set<string>();

/** Those of them a plugin says how to highlight or edit now. */
const defined = new Set<string>();

const isNames = (v: unknown): v is string[] => Array.isArray(v) && v.every((x) => typeof x === "string" && !!x.trim());

function validate(spec: LanguageSpec) {
  if (!spec || typeof spec !== "object") throw new Error("languages.register needs a language");
  if (typeof spec.id !== "string" || !spec.id.trim()) throw new Error("A language needs an id");
  for (const k of ["extensions", "filenames", "aliases"] as const)
    if (spec[k] !== undefined && !isNames(spec[k])) throw new Error(`A language's ${k} are a list of names`);
  if (!spec.extensions?.length && !spec.filenames?.length) throw new Error("A language needs the extensions or names of its files");
  const bad = spec.extensions?.find((e) => !/^\../.test(e));
  if (bad !== undefined) throw new Error(`The extension "${bad}" doesn't start with a dot`);
}

/**
 * Puts files in a language. The last to claim an extension or a name has it, until it is
 * taken away again, which is what the function returned does.
 */
export function registerLanguage(spec: LanguageSpec): () => void {
  validate(spec);
  const { id, tokens, configuration } = spec;
  const known = monaco.languages.getLanguages().some((l) => l.id === id);
  const defines = !!(tokens || configuration);
  // Taking a tokenizer away doesn't bring back the one it replaced.
  if (defines && known && !added.has(id)) throw new Error(`Matrix already highlights "${id}"`);
  if (defines && defined.has(id)) throw new Error(`Another plugin already highlights "${id}"`);

  const files: Monaco.languages.ILanguageExtensionPoint = {
    id,
    extensions: [...(spec.extensions ?? [])],
    filenames: [...(spec.filenames ?? [])],
    ...(spec.aliases?.length && { aliases: [...spec.aliases] }),
  };
  const parts: Monaco.IDisposable[] = [];
  const undo = () => {
    for (const p of parts.splice(0)) p.dispose();
    if (defines) defined.delete(id);
    // Monaco has no way to take a language away. It keeps this object, though, and reads all
    // of them again whenever one is registered, so an empty one gives the files back.
    files.extensions = [];
    files.filenames = [];
    delete files.aliases;
    monaco.languages.register(files);
  };

  if (!known) added.add(id);
  if (defines) defined.add(id);
  monaco.languages.register(files);
  try {
    if (tokens) parts.push(monaco.languages.setMonarchTokensProvider(id, tokens));
    if (configuration) parts.push(monaco.languages.setLanguageConfiguration(id, configuration));
  } catch (e) {
    undo();
    throw e;
  }
  return undo;
}
