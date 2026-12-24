// Runs against the real Monaco, which keeps the languages.
import { afterEach, describe, expect, it, vi } from "vitest";
import { monaco } from "../monaco-setup";
import { registerLanguage, type LanguageSpec } from "./languages";

vi.mock("../monaco-setup", async () => ({ monaco: await import("monaco-editor/editor/editor.api") }));

// What Monaco itself knows in the app.
monaco.languages.register({ id: "objective-c", extensions: [".m"], aliases: ["Objective-C"] });
monaco.languages.register({ id: "c", extensions: [".c", ".h"] });

let disposers: (() => void)[] = [];
const register = (spec: LanguageSpec) => {
  const d = registerLanguage(spec);
  disposers.push(d);
  return d;
};
const open = (path: string, text = "") => monaco.editor.createModel(text, undefined, monaco.Uri.from({ scheme: "remote", path }));
const types = (text: string, id: string) => monaco.editor.tokenize(text, id)[0].map((t) => t.type);

afterEach(() => {
  for (const d of disposers.splice(0).reverse()) d();
  for (const m of monaco.editor.getModels()) m.dispose();
});

const toy: LanguageSpec = {
  id: "toy",
  extensions: [".toy"],
  aliases: ["Toy"],
  tokens: { tokenizer: { root: [[/let/, "keyword"], [/\w+/, "identifier"]] } },
  configuration: { comments: { lineComment: "#" } },
};

describe("files of a language Matrix knows", () => {
  it("changes open files to it, and back when it is taken away", () => {
    const file = open("/repo/main.mm");
    expect(file.getLanguageId()).toBe("plaintext");
    const off = register({ id: "objective-c", extensions: [".mm"] });
    expect(file.getLanguageId()).toBe("objective-c");
    expect(open("/repo/other.MM").getLanguageId()).toBe("objective-c");
    // Its own files stay.
    expect(open("/repo/a.m").getLanguageId()).toBe("objective-c");

    off();
    expect(file.getLanguageId()).toBe("plaintext");
    expect(open("/repo/b.m").getLanguageId()).toBe("objective-c");

    register({ id: "objective-c", extensions: [".mm"] });
    expect(file.getLanguageId()).toBe("objective-c");
  });

  it("goes by whole names too", () => {
    register({ id: "c", filenames: ["Cfile"] });
    expect(open("/repo/Cfile").getLanguageId()).toBe("c");
    expect(open("/repo/MyCfile").getLanguageId()).toBe("plaintext");
  });

  it("gives an extension to the last that claims it, until that is gone", () => {
    const header = open("/repo/a.h");
    const off = register({ id: "objective-c", extensions: [".h"] });
    expect(header.getLanguageId()).toBe("objective-c");
    off();
    expect(header.getLanguageId()).toBe("c");
  });

  it("keeps its own copy of the files", () => {
    const extensions = [".mm"];
    register({ id: "objective-c", extensions });
    extensions.push(".c");
    register({ id: "c", filenames: ["Cfile"] });
    expect(open("/repo/a.c").getLanguageId()).toBe("c");
  });

  it("doesn't let its highlighting be replaced", () => {
    expect(() => registerLanguage({ ...toy, id: "c" })).toThrow('Matrix already highlights "c"');
    expect(open("/repo/a.toy").getLanguageId()).toBe("plaintext");
  });
});

describe("a new language", () => {
  it("is highlighted as the plugin says, again after it was taken away", () => {
    const off = register(toy);
    expect(open("/repo/a.toy").getLanguageId()).toBe("toy");
    expect(types("let x", "toy")).toEqual(["keyword.toy", "source.toy", "identifier.toy"]);
    off();
    expect(open("/repo/b.toy").getLanguageId()).toBe("plaintext");
    register(toy);
    expect(types("let", "toy")).toEqual(["keyword.toy"]);
  });

  it("can be given more files by another plugin, but not other highlighting", () => {
    register(toy);
    register({ id: "toy", extensions: [".toys"] });
    expect(open("/repo/a.toys").getLanguageId()).toBe("toy");
    expect(() => registerLanguage(toy)).toThrow('Another plugin already highlights "toy"');
  });

  it("leaves nothing behind when its highlighting is wrong", () => {
    const wrong = { ...toy, id: "wrong", extensions: [".wrong"], tokens: {} as never };
    expect(() => registerLanguage(wrong)).toThrow("tokenizer");
    expect(open("/repo/a.wrong").getLanguageId()).toBe("plaintext");
    register({ ...wrong, tokens: toy.tokens });
    expect(open("/repo/b.wrong").getLanguageId()).toBe("wrong");
  });
});

it.each<[string, unknown, string]>([
  ["nothing", null, "needs a language"],
  ["no id", { extensions: [".x"] }, "needs an id"],
  ["no files", { id: "x" }, "extensions or names"],
  ["empty lists", { id: "x", extensions: [], filenames: [] }, "extensions or names"],
  ["one extension", { id: "x", extensions: ".x" }, "extensions are a list"],
  ["empty names", { id: "x", filenames: [""] }, "filenames are a list"],
  ["aliases that aren't names", { id: "x", extensions: [".x"], aliases: [1] }, "aliases are a list"],
  ["an extension without its dot", { id: "x", extensions: ["mm"] }, 'extension "mm" doesn\'t start with a dot'],
])("refuses %s", (_, spec, message) => {
  expect(() => registerLanguage(spec as LanguageSpec)).toThrow(message);
});
