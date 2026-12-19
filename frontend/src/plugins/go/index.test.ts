import { expect, it, vi } from "vitest";
import type { MatrixPluginAPI } from "../api";
import go, { GOPLS } from ".";

it("registers gopls, which go install puts in ~/go/bin", async () => {
  const registerServer = vi.fn<MatrixPluginAPI["languages"]["registerServer"]>(() => () => {});
  await go.activate({ languages: { registerServer } } as unknown as MatrixPluginAPI);
  expect(registerServer).toHaveBeenCalledWith(GOPLS);
  expect(GOPLS).toMatchObject({ languages: ["go", "go.mod", "go.work"], command: "gopls", paths: ["$HOME/go/bin"], install: { command: "go install golang.org/x/tools/gopls@latest" } });
});
