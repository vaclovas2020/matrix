import { expect, it, vi } from "vitest";
import type { MatrixPluginAPI } from "../api";
import typescript, { LAUNCHER, TS_SERVER } from ".";

it("registers a TypeScript server, picked by a launcher, and installs TypeScript 7 with npm", async () => {
  const registerServer = vi.fn<MatrixPluginAPI["languages"]["registerServer"]>(() => () => {});
  await typescript.activate({ languages: { registerServer } } as unknown as MatrixPluginAPI);
  expect(registerServer).toHaveBeenCalledWith(TS_SERVER);
  expect(TS_SERVER).toMatchObject({
    languages: ["typescript", "javascript"],
    languageIds: { ".tsx": "typescriptreact", ".jsx": "javascriptreact" },
    command: "sh",
    args: ["-c", LAUNCHER],
    install: { command: "npm install -g typescript" },
  });
});

it("prefers the project's TypeScript 7, then the one on PATH, then typescript-language-server, else exits as not found", () => {
  const lines = LAUNCHER.split("\n");
  expect(lines[1]).toContain("exec node_modules/.bin/tsc --lsp --stdio");
  expect(lines[2]).toContain("exec tsc --lsp --stdio");
  expect(lines[3]).toContain("exec typescript-language-server --stdio");
  expect(lines[4]).toBe("exit 127");
});
