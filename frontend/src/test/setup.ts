// Runs before every test file. Replaces what only exists inside the app window: the Go
// backend, the Wails runtime and a few browser features that jsdom lacks.
import "@testing-library/jest-dom/vitest";
import { cleanup } from "@testing-library/react";
import { afterEach, beforeEach, vi } from "vitest";

vi.mock("@wailsio/runtime", async () => (await import("./wails-runtime")).runtime);

// Without a factory every bound Go method becomes a vi.fn(). Tests set the answers with
// vi.mocked(FS.ReadFile).mockResolvedValue(…).
vi.mock("../../bindings/github.com/vaclovas2020/matrix/internal/about");
vi.mock("../../bindings/github.com/vaclovas2020/matrix/internal/git");
vi.mock("../../bindings/github.com/vaclovas2020/matrix/internal/lsp");
vi.mock("../../bindings/github.com/vaclovas2020/matrix/internal/mcp");
vi.mock("../../bindings/github.com/vaclovas2020/matrix/internal/menu");
vi.mock("../../bindings/github.com/vaclovas2020/matrix/internal/plugins");
vi.mock("../../bindings/github.com/vaclovas2020/matrix/internal/remotefs");
vi.mock("../../bindings/github.com/vaclovas2020/matrix/internal/resources");
vi.mock("../../bindings/github.com/vaclovas2020/matrix/internal/shell");
vi.mock("../../bindings/github.com/vaclovas2020/matrix/internal/sshconn");
vi.mock("../../bindings/github.com/vaclovas2020/matrix/internal/terminal");
vi.mock("../../bindings/github.com/vaclovas2020/matrix/internal/update");
vi.mock("../../bindings/github.com/vaclovas2020/matrix/internal/window");

// Monaco is slow to load and needs web workers. buffers.test.ts brings back the real one.
vi.mock("../monaco-setup", () => ({ monaco: {} }));

window.matchMedia = (media) =>
  Object.assign(new EventTarget(), {
    media,
    matches: false,
    onchange: null,
    addListener() {},
    removeListener() {},
  }) as MediaQueryList;

window.ResizeObserver = class {
  observe() {}
  unobserve() {}
  disconnect() {}
};

Element.prototype.scrollIntoView = () => {};
// xterm.js looks for a canvas when it loads.
HTMLCanvasElement.prototype.getContext = () => null;

// Don't import the app's own modules above or in here (other than api.ts): they would be
// loaded before a test file can mock them.
const { About, FS, Git, LSP, MCP, Menu, Plugins, SSH, Term, Updates, Windows } = await import("../api");

beforeEach(() => {
  localStorage.clear();
  // Go methods always return a promise, also when a test doesn't care about the answer.
  for (const service of [About, FS, Git, LSP, MCP, Menu, Plugins, SSH, Term, Updates, Windows])
    for (const method of Object.values(service)) if (vi.isMockFunction(method)) method.mockReset().mockResolvedValue(undefined);
});

afterEach(cleanup);
