import { afterEach, expect, it, vi } from "vitest";
import { registerServer as register, resetLanguageServers } from "../../lsp/servers";
import type { MatrixPluginAPI } from "../api";
import go, { GOPLS } from ".";

vi.mock("../../monaco-setup", () => ({ monaco: {} }));

afterEach(resetLanguageServers);

it("registers gopls, which go install puts in ~/go/bin", async () => {
  const registerServer = vi.fn<MatrixPluginAPI["languages"]["registerServer"]>(() => () => {});
  await go.activate({ languages: { registerServer } } as unknown as MatrixPluginAPI);
  expect(registerServer).toHaveBeenCalledWith(GOPLS);
  expect(GOPLS).toMatchObject({ languages: ["go", "go.mod", "go.work"], command: "gopls", paths: ["$HOME/go/bin"], install: { command: "go install golang.org/x/tools/gopls@latest" } });
});

it("runs gopls in Docker too, in an image built with go install, keeping the module cache", () => {
  expect(GOPLS.docker).toMatchObject({ image: "matrix-lsp/gopls", command: "gopls", volumes: ["matrix-go-mod:/go/pkg/mod", "matrix-go-cache:/root/.cache"], env: { GOTOOLCHAIN: "auto" } });
  expect(GOPLS.docker.dockerfile).toBe("FROM docker.io/library/golang:latest\nRUN go install golang.org/x/tools/gopls@latest\n");
  expect(() => register("go", GOPLS)()).not.toThrow();
});
