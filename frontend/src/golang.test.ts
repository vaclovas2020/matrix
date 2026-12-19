import * as monaco from "monaco-editor";
import { beforeAll, describe, expect, it, vi } from "vitest";
import { goModLanguage, goSumLanguage, goWorkLanguage, moduleFileConfiguration, registerGoModLanguages } from "./golang";

/** Each line's tokens as [text, type] pairs, leaving out spaces. */
function tokens(text: string, language: string) {
  const lines = text.split("\n");
  return monaco.editor.tokenize(text, language).map((line, i) =>
    line
      .map((t, j) => [lines[i].slice(t.offset, line[j + 1]?.offset), t.type.replace(/\.go(mod|sum)$/, "")])
      .filter(([s]) => s.trim()),
  );
}

describe("in Monaco", () => {
  beforeAll(() => registerGoModLanguages(monaco.languages));

  it("picks the languages by the file's name", () => {
    const ids = (name: string) => monaco.languages.getLanguages().filter((l) => l.filenames?.includes(name)).map((l) => l.id);
    expect(ids("go.mod")).toEqual(["go.mod"]);
    expect(ids("go.work")).toEqual(["go.work"]);
    expect(ids("go.sum")).toEqual(["go.sum"]);
  });

  it("colours go.mod's directives, paths, versions and comments", () => {
    const text = [
      "module github.com/me/app // the app",
      "go 1.22rc1",
      "toolchain go1.22.0",
      "require (",
      "\tgolang.org/x/tools v0.30.0 // indirect",
      "\tgithub.com/a/b v0.0.0-20240101000000-abcdef123456",
      "\tgithub.com/c/d v2.0.0+incompatible",
      ")",
      'replace v8.dev/x => ../x',
      'retract "v1.0.0" `why`',
    ].join("\n");
    expect(tokens(text, "go.mod")).toEqual([
      [["module", "keyword"], ["github.com/me/app", "type"], ["// the app", "comment"]],
      [["go", "keyword"], ["1.22rc1", "number"]],
      [["toolchain", "keyword"], ["go1.22.0", "number"]],
      [["require", "keyword"], ["(", "delimiter.parenthesis"]],
      [["golang.org/x/tools", "type"], ["v0.30.0", "number"], ["// indirect", "comment"]],
      [["github.com/a/b", "type"], ["v0.0.0-20240101000000-abcdef123456", "number"]],
      [["github.com/c/d", "type"], ["v2.0.0+incompatible", "number"]],
      [[")", "delimiter.parenthesis"]],
      [["replace", "keyword"], ["v8.dev/x", "type"], ["=>", "operator"], ["../x", "type"]],
      [["retract", "keyword"], ['"v1.0.0"', "string"], ["`why`", "string"]],
    ]);
  });

  it("reads escapes in strings", () => {
    expect(tokens('retract "a\\"b"', "go.mod")).toEqual([[["retract", "keyword"], ['"a', "string"], ['\\"', "string.escape"], ['b"', "string"]]]);
  });

  it("knows go.work's own directives", () => {
    expect(tokens("use ./app\nmodule x", "go.work")).toEqual([
      [["use", "keyword"], ["./app", "type"]],
      [["module", "type"], ["x", "type"]],
    ]);
  });

  it("colours go.sum's paths, versions and hashes", () => {
    const text = [
      "github.com/creack/pty v1.1.24 h1:bJrF4RRfyJnbTJqzRLHzcGaZK1NeM5kTC9jGgovnR1s=",
      "github.com/creack/pty v1.1.24/go.mod h1:NX3SzP+inril6yawo5CQXx8+fk145lPDC6pumgx0mVg=",
    ].join("\n");
    expect(tokens(text, "go.sum")).toEqual([
      [["github.com/creack/pty", "type"], ["v1.1.24", "number"], ["h1:bJrF4RRfyJnbTJqzRLHzcGaZK1NeM5kTC9jGgovnR1s=", "string"]],
      [["github.com/creack/pty", "type"], ["v1.1.24/go.mod", "number"], ["h1:NX3SzP+inril6yawo5CQXx8+fk145lPDC6pumgx0mVg=", "string"]],
    ]);
  });
});

it("registers each language once, with // comments in go.mod and go.work", () => {
  type L = typeof monaco.languages;
  const languages = {
    getLanguages: vi.fn<L["getLanguages"]>(() => [{ id: "go.work" }]),
    register: vi.fn<L["register"]>(),
    setMonarchTokensProvider: vi.fn<L["setMonarchTokensProvider"]>(),
    setLanguageConfiguration: vi.fn<L["setLanguageConfiguration"]>(),
  };
  registerGoModLanguages(languages);
  expect(languages.register.mock.calls.map(([l]) => l.id)).toEqual(["go.mod", "go.sum"]);
  expect(languages.setMonarchTokensProvider.mock.calls).toEqual([
    ["go.mod", goModLanguage],
    ["go.sum", goSumLanguage],
  ]);
  expect(languages.setLanguageConfiguration.mock.calls).toEqual([["go.mod", moduleFileConfiguration]]);
  expect(moduleFileConfiguration.comments).toEqual({ lineComment: "//" });
  expect(goWorkLanguage.keywords).toContain("use");
});
