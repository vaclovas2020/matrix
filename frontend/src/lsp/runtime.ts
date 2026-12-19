// Where each language server runs on each machine: on the machine itself, or in a container
// there, of Docker or of Podman, which takes the same commands. The choice is kept in localStorage, so every window shares it, by server and by
// machine ("gopls@this Mac", "gopls@me@box"). Servers run on the machine until Docker is
// picked for them.

/** local: the machine runs the server's command; docker: a container of Docker or Podman there does. */
export type Runtime = "local" | "docker";

/** How a plugin's server runs in Docker (see docs/plugins.md). */
export interface DockerSpec {
  /** The image Matrix builds and runs, e.g. "matrix-lsp/gopls". */
  image: string;
  /** What builds it: the text of a Dockerfile. */
  dockerfile: string;
  /** The command in the container, when it isn't the server's own. */
  command?: string;
  args?: string[];
  /** Volumes mounted too, as docker run's -v takes them, e.g. "matrix-go-mod:/go/pkg/mod". */
  volumes?: string[];
  /** Variables set in the container. */
  env?: Record<string, string>;
}

const KEY = "matrix.lsp.runtime";

/** Where Docker's and Podman's commands often are, which a login shell's PATH may lack. */
export const DOCKER_PATHS = ["/usr/local/bin", "/opt/homebrew/bin", "$HOME/.docker/bin", "/opt/podman/bin"];

function load(): Record<string, Runtime> {
  try {
    const v: unknown = JSON.parse(localStorage.getItem(KEY) ?? "{}");
    return v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, Runtime>) : {};
  } catch {
    return {};
  }
}

const keyOf = (server: string, where: string) => `${server}@${where}`;

/** Where the server runs on the machine named `where`. */
export const runtimeOf = (server: string, where: string): Runtime => (load()[keyOf(server, where)] === "docker" ? "docker" : "local");

/** Keeps where the server runs on the machine named `where`. */
export function setRuntime(server: string, where: string, runtime: Runtime) {
  const all = load();
  if (runtime === "docker") all[keyOf(server, where)] = "docker";
  else delete all[keyOf(server, where)];
  localStorage.setItem(KEY, JSON.stringify(all));
}

const listeners = new Set<() => void>();

/** Calls `fn` when another window changes where servers run. Returns what stops that. */
export function onRuntimeChanged(fn: () => void): () => void {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

window.addEventListener("storage", (e) => {
  if (e.key === KEY || e.key === null) for (const fn of listeners) fn();
});

/** Quotes s as one word of the shell. */
export const shellQuote = (s: string) => `'${s.replace(/'/g, `'\\''`)}'`;

/**
 * The command that builds a server's image from its Dockerfile, on one line for a terminal.
 * It builds with Docker, or with Podman, whichever is running, Docker first; with neither
 * running, with the one that is there, which then says what is wrong. It runs in sh, as the
 * terminal's shell may be another.
 */
export function buildCommand(docker: DockerSpec): string {
  const lines = docker.dockerfile.replace(/\s+$/, "").split("\n").map(shellQuote).join(" ");
  const script = [
    `PATH="$PATH:${DOCKER_PATHS.join(":")}"`,
    `e=; for c in docker podman; do if command -v "$c" >/dev/null 2>&1 && "$c" info >/dev/null 2>&1; then e=$c; break; fi; done`,
    `[ -n "$e" ] || e=$(command -v docker || command -v podman) || { echo "Neither Docker nor Podman is installed." >&2; exit 127; }`,
    `printf '%s\\n' ${lines} | "$e" build --pull -t ${shellQuote(docker.image)} -`,
  ].join("; ");
  return `sh -c ${shellQuote(script)}`;
}
