import { describe, expect, it, vi } from "vitest";
import { buildCommand, onRuntimeChanged, runtimeOf, setRuntime, shellQuote } from "./runtime";

describe("where servers run", () => {
  it("runs them on the machine until Docker is picked, by server and machine", () => {
    expect(runtimeOf("gopls", "this Mac")).toBe("local");
    setRuntime("gopls", "this Mac", "docker");
    expect(runtimeOf("gopls", "this Mac")).toBe("docker");
    expect(runtimeOf("gopls", "me@box")).toBe("local");
    expect(runtimeOf("typescript", "this Mac")).toBe("local");
    expect(JSON.parse(localStorage.getItem("matrix.lsp.runtime")!)).toEqual({ "gopls@this Mac": "docker" });
    setRuntime("gopls", "this Mac", "local");
    expect(runtimeOf("gopls", "this Mac")).toBe("local");
    expect(localStorage.getItem("matrix.lsp.runtime")).toBe("{}");
  });

  it("ignores what it can't read", () => {
    for (const bad of ["not json", "[]", "null", '{"gopls@this Mac":"podman"}']) {
      localStorage.setItem("matrix.lsp.runtime", bad);
      expect(runtimeOf("gopls", "this Mac")).toBe("local");
    }
    setRuntime("gopls", "this Mac", "docker");
    expect(runtimeOf("gopls", "this Mac")).toBe("docker");
  });

  it("follows the choices of other windows", () => {
    const fn = vi.fn<() => void>();
    const stop = onRuntimeChanged(fn);
    window.dispatchEvent(new StorageEvent("storage", { key: "matrix.lsp.runtime" }));
    window.dispatchEvent(new StorageEvent("storage", { key: null }));
    window.dispatchEvent(new StorageEvent("storage", { key: "matrix.other" }));
    expect(fn).toHaveBeenCalledTimes(2);
    stop();
    window.dispatchEvent(new StorageEvent("storage", { key: "matrix.lsp.runtime" }));
    expect(fn).toHaveBeenCalledTimes(2);
  });
});

describe("building an image", () => {
  it("pipes the Dockerfile to the build of Docker or Podman, whichever runs, in sh", () => {
    const command = buildCommand({ image: "matrix-lsp/gopls", dockerfile: "FROM golang:latest\nRUN echo 'hi'\n\n" });
    // sh runs it whatever the terminal's shell is; this is what sh gets.
    expect(command.startsWith("sh -c '") && command.endsWith("'")).toBe(true);
    const script = command.slice("sh -c '".length, -1).split(`'\\''`).join("'");
    expect(script).toBe(
      String.raw`PATH="$PATH:/usr/local/bin:/opt/homebrew/bin:$HOME/.docker/bin:/opt/podman/bin"; ` +
        String.raw`e=; for c in docker podman; do if command -v "$c" >/dev/null 2>&1 && "$c" info >/dev/null 2>&1; then e=$c; break; fi; done; ` +
        String.raw`[ -n "$e" ] || e=$(command -v docker || command -v podman) || { echo "Neither Docker nor Podman is installed." >&2; exit 127; }; ` +
        String.raw`printf '%s\n' 'FROM golang:latest' 'RUN echo '\''hi'\''' | "$e" build --pull -t 'matrix-lsp/gopls' -`,
    );
    expect(shellQuote("a b")).toBe("'a b'");
  });
});
