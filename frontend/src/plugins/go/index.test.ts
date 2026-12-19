import { afterEach, expect, it, vi } from "vitest";
import { registerServer as register, resetLanguageServers } from "../../lsp/servers";
import type { MatrixPluginAPI } from "../api";
import go, { GOPLS, GOPLS_DOCKERFILE } from ".";

vi.mock("../../monaco-setup", () => ({ monaco: {} }));

afterEach(resetLanguageServers);

it("registers gopls, which go install puts in ~/go/bin", async () => {
  const registerServer = vi.fn<MatrixPluginAPI["languages"]["registerServer"]>(() => () => {});
  await go.activate({ languages: { registerServer } } as unknown as MatrixPluginAPI);
  expect(registerServer).toHaveBeenCalledWith(GOPLS);
  expect(GOPLS).toMatchObject({ languages: ["go", "go.mod", "go.work"], command: "gopls", paths: ["$HOME/go/bin"], install: { command: "go install golang.org/x/tools/gopls@latest" } });
});

it("runs gopls in Docker too, keeping the module cache", () => {
  expect(GOPLS.docker).toMatchObject({ image: "matrix-lsp/gopls", command: "gopls", volumes: ["matrix-go-mod:/go/pkg/mod", "matrix-go-cache:/root/.cache"], env: { GOTOOLCHAIN: "auto" } });
  expect(GOPLS.docker.dockerfile).toBe(GOPLS_DOCKERFILE);
  expect(() => register("go", GOPLS)()).not.toThrow();
});

it("builds gopls in a stage of its own and keeps only it and Alpine's Go in the image", () => {
  const lines = GOPLS_DOCKERFILE.trimEnd().split("\n");
  expect(lines).toEqual([
    "FROM docker.io/library/golang:alpine AS build",
    "RUN CGO_ENABLED=0 go install golang.org/x/tools/gopls@latest",
    "FROM docker.io/library/golang:alpine",
    "COPY --from=build /go/bin/gopls /go/bin/gopls",
  ]);
  expect(GOPLS_DOCKERFILE).not.toMatch(/golang:latest/);
});
