// Languages for Go's module files, which Monaco doesn't know: go.mod and go.work, which gopls
// also serves, and go.sum. Registered before any file opens, so that Monaco picks them by the
// file's name.
import type * as Monaco from "monaco-editor";

type Languages = Pick<typeof Monaco.languages, "getLanguages" | "register" | "setMonarchTokensProvider" | "setLanguageConfiguration">;

// A version ends where the token does: at a space, a parenthesis, a comment or the line's end.
const end = String.raw`(?=[\s()]|//|$)`;

/** v1.2.3, v0.0.0-20240101000000-abcdef123456, v2.0.0+incompatible. */
const version = new RegExp(String.raw`v\d+(\.\d+){0,2}(-[0-9A-Za-z.-]+)?(\+[0-9A-Za-z.-]+)?` + end);

/** What the go and toolchain directives name: 1.22, 1.21rc2, go1.22.0, local. */
const goVersion = new RegExp(String.raw`(go)?\d+(\.\d+)*([a-z]+\d*)?` + end);

function moduleFile(keywords: string[]): Monaco.languages.IMonarchLanguage {
  return {
    defaultToken: "",
    tokenPostfix: ".gomod",
    keywords,
    brackets: [{ open: "(", close: ")", token: "delimiter.parenthesis" }],
    tokenizer: {
      root: [
        [/\/\/.*$/, "comment"],
        [/=>/, "operator"],
        [/[()]/, "@brackets"],
        [/"/, "string", "@string"],
        [/`[^`]*`/, "string"],
        [version, "number"],
        [goVersion, "number"],
        // A keyword, a module path or a folder: anything up to a space, a bracket or a comment.
        [/(?:[^\s()"`/]|\/(?!\/))+/, { cases: { "@keywords": "keyword", "@default": "type" } }],
        [/\s+/, "white"],
      ],
      string: [
        [/[^\\"]+/, "string"],
        [/\\./, "string.escape"],
        [/"/, "string", "@pop"],
      ],
    },
  };
}

export const goModLanguage = moduleFile(["module", "go", "toolchain", "require", "replace", "exclude", "retract", "godebug", "tool", "ignore"]);

export const goWorkLanguage = moduleFile(["go", "toolchain", "use", "replace", "godebug"]);

/** Each line is a module path, a version, maybe with /go.mod after it, and a hash. */
export const goSumLanguage: Monaco.languages.IMonarchLanguage = {
  defaultToken: "",
  tokenPostfix: ".gosum",
  tokenizer: {
    root: [
      [/h\d+:[A-Za-z0-9+/=]+/, "string"],
      [/v\d+(\.\d+){0,2}(-[0-9A-Za-z.-]+)?(\+[0-9A-Za-z.-]+)?(\/go\.mod)?(?=\s|$)/, "number"],
      [/\S+/, "type"],
      [/\s+/, "white"],
    ],
  },
};

export const moduleFileConfiguration: Monaco.languages.LanguageConfiguration = {
  comments: { lineComment: "//" },
  brackets: [["(", ")"]],
  autoClosingPairs: [
    { open: "(", close: ")" },
    { open: '"', close: '"', notIn: ["string", "comment"] },
    { open: "`", close: "`", notIn: ["string", "comment"] },
  ],
  surroundingPairs: [
    { open: "(", close: ")" },
    { open: '"', close: '"' },
    { open: "`", close: "`" },
  ],
};

const definitions: { language: Monaco.languages.ILanguageExtensionPoint; tokens: Monaco.languages.IMonarchLanguage; config?: Monaco.languages.LanguageConfiguration }[] = [
  { language: { id: "go.mod", filenames: ["go.mod"], aliases: ["Go Module"] }, tokens: goModLanguage, config: moduleFileConfiguration },
  { language: { id: "go.work", filenames: ["go.work"], aliases: ["Go Workspace"] }, tokens: goWorkLanguage, config: moduleFileConfiguration },
  { language: { id: "go.sum", filenames: ["go.sum"], aliases: ["Go Checksums"] }, tokens: goSumLanguage },
];

/** Adds the languages of go.mod, go.work and go.sum to Monaco, once. */
export function registerGoModLanguages(languages: Languages) {
  const known = new Set(languages.getLanguages().map((l) => l.id));
  for (const { language, tokens, config } of definitions) {
    if (known.has(language.id)) continue;
    languages.register(language);
    languages.setMonarchTokensProvider(language.id, tokens);
    if (config) languages.setLanguageConfiguration(language.id, config);
  }
}
