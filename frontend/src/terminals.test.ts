// Uses the real xterm.js, and keeps hold of its instances to type into them.
import type { Terminal } from "@xterm/xterm";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Term } from "./api";
import * as terminals from "./terminals";
import { emit } from "./test/wails-runtime";

type KeyHandler = (e: KeyboardEvent) => boolean;
const created = vi.hoisted(() => [] as { term: Terminal; onKey: KeyHandler }[]);

vi.mock(import("@xterm/xterm"), async (original) => {
  const real = await original();
  class Recorded extends real.Terminal {
    attachCustomKeyEventHandler(onKey: KeyHandler) {
      created.push({ term: this, onKey });
      super.attachCustomKeyEventHandler(onKey);
    }
  }
  return { ...real, Terminal: Recorded };
});

const onExit = vi.fn<(unexpected: boolean) => void>();
const { create } = terminals;
const start = () => {
  create("t1", onExit);
  return created[created.length - 1];
};
const line = (term: Terminal, n: number) => term.buffer.active.getLine(n)?.translateToString(true);

beforeEach(() => onExit.mockReset());
afterEach(() => terminals.dispose("t1"));

describe("output", () => {
  it("decodes UTF-8, also when a character is split between two events", async () => {
    const { term } = start();
    const bytes = [...new TextEncoder().encode("labas ąžuol")];
    const send = (part: number[]) => emit("term:data", { id: "t1", data: btoa(String.fromCharCode(...part)) });
    await send(bytes.slice(0, 7));
    await send(bytes.slice(7));
    await vi.waitFor(() => expect(line(term, 0)).toBe("labas ąžuol"));
  });

  it("ignores events of a closed terminal", async () => {
    start();
    terminals.dispose("t1");
    await emit("term:data", { id: "t1", data: btoa("late") });
    await emit("term:exit", { id: "t1", error: "", unexpected: true });
    expect(onExit).not.toHaveBeenCalled();
  });

  it("shows why the shell ended", async () => {
    const { term } = start();
    await emit("term:exit", { id: "t1", error: "killed", unexpected: true });
    expect(onExit).toHaveBeenCalledWith(true);
    await vi.waitFor(() => expect(line(term, 1)).toBe("[process exited: killed]"));
  });
});

describe("input", () => {
  it("is sent in order, one call at a time", async () => {
    const { term } = start();
    let finish!: () => void;
    vi.mocked(Term.Write).mockReturnValueOnce(new Promise<void>((r) => (finish = r)) as ReturnType<typeof Term.Write>);
    term.input("a");
    term.input("b");
    term.input("c");
    expect(vi.mocked(Term.Write).mock.calls).toEqual([["t1", "a"]]);
    finish();
    await vi.waitFor(() => expect(vi.mocked(Term.Write).mock.calls).toEqual([["t1", "a"], ["t1", "bc"]]));
  });

  it("goes on after a failed call", async () => {
    const { term } = start();
    vi.mocked(Term.Write).mockRejectedValueOnce(new Error("closed"));
    term.input("a");
    term.input("b");
    await vi.waitFor(() => expect(Term.Write).toHaveBeenLastCalledWith("t1", "b"));
  });

  it("Shift+Enter sends a newline that Claude Code understands", () => {
    const { onKey } = start();
    const e = new KeyboardEvent("keydown", { key: "Enter", shiftKey: true, cancelable: true });
    expect(onKey(e)).toBe(false);
    expect(e.defaultPrevented).toBe(true);
    expect(Term.Write).toHaveBeenCalledWith("t1", "\x1b\r");
  });

  it.each([
    ["Enter", {}, true],
    ["c", { ctrlKey: true }, true],
    ["s", { metaKey: true }, false],
    ["k", { metaKey: true }, false],
  ])("key %s with %o goes to the shell: %s", (key, mods, want) => {
    const { onKey } = start();
    expect(onKey(new KeyboardEvent("keydown", { key, ...mods }))).toBe(want);
    expect(Term.Write).not.toHaveBeenCalled();
  });
});

it("tells the shell about a new size", () => {
  const { term } = start();
  term.resize(100, 30);
  expect(Term.Resize).toHaveBeenCalledWith("t1", 100, 30);
});

it("tells a shell that has just started its current size", () => {
  const { term } = start();
  term.resize(100, 30); // laid out while the shell was starting
  vi.mocked(Term.Resize).mockClear();
  terminals.started("t1");
  expect(Term.Resize).toHaveBeenCalledWith("t1", 100, 30);
});

it("moves between containers and can be focused there", () => {
  const { term } = start();
  const [one, two] = [document.createElement("div"), document.createElement("div")];
  document.body.append(one, two);
  const detach = terminals.attach("t1", one);
  const element = term.element!;
  expect(one).toContainElement(element);
  terminals.attach("t1", two);
  // The old place lets go only afterwards, and must not take it out of the new one.
  detach();
  expect(two).toContainElement(element);
  expect(terminals.hasFocus("t1")).toBe(false);
  terminals.focus("t1");
  expect(terminals.hasFocus("t1")).toBe(true);
  terminals.dispose("t1");
  expect(two).toBeEmptyDOMElement();
  one.remove();
  two.remove();
});
