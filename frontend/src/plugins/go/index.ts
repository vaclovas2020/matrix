// The built-in Go plugin: runs gopls where the workspace is, for errors, completion, hover,
// go to definition, formatting and the outline in Go files, and errors, hover and fixes in
// go.mod and go.work. It uses the same API as installed plugins, so it is also the example
// for writing a plugin for another language.
import type { PluginModule } from "../api";

export const GOPLS_DOCKERFILE = [
  "FROM docker.io/library/golang:alpine AS build",
  "RUN CGO_ENABLED=0 go install golang.org/x/tools/gopls@latest",
  "FROM docker.io/library/golang:alpine",
  "COPY --from=build /go/bin/gopls /go/bin/gopls",
  "",
].join("\n");

export const GOPLS = {
  id: "gopls",
  name: "gopls",
  languages: ["go", "go.mod", "go.work"],
  command: "gopls",
  args: [],
  // Where `go install` puts it, which a login shell's PATH often lacks.
  paths: ["$HOME/go/bin"],
  install: { command: "go install golang.org/x/tools/gopls@latest", label: "Install gopls" },
  // Or in Docker or Podman, in an image of Go with gopls; the base image's full name spares
  // Podman asking which registry it is on. gopls runs the go command, so the image keeps
  // Go, but Alpine's, and gopls is built in a stage of its own, so neither Debian's
  // compilers nor the modules and build cache of building it stay in the image. The
  // volumes keep the modules gopls downloads and Go's build cache between containers.
  docker: {
    image: "matrix-lsp/gopls",
    dockerfile: GOPLS_DOCKERFILE,
    command: "gopls",
    args: [],
    volumes: ["matrix-go-mod:/go/pkg/mod", "matrix-go-cache:/root/.cache"],
    // The image's Go uses only itself; a module may need a newer one, which Go then downloads.
    env: { GOTOOLCHAIN: "auto" },
  },
};

const go: PluginModule = {
  activate(api) {
    api.languages.registerServer(GOPLS);
  },
};

export default go;
