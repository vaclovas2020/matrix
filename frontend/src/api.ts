// Thin re-exports of the generated Wails bindings.
export { Service as SSH } from "../bindings/github.com/vaclovas2020/matrix/internal/sshconn";
export type {
  ConnectionInfo,
  ConnectRequest,
  ConnectResult,
  Host,
  HostKeyPrompt,
} from "../bindings/github.com/vaclovas2020/matrix/internal/sshconn";
export { Service as FS } from "../bindings/github.com/vaclovas2020/matrix/internal/remotefs";
export type { ClaudeSession, Drop, Entry, FileContent } from "../bindings/github.com/vaclovas2020/matrix/internal/remotefs";
export { Service as Git } from "../bindings/github.com/vaclovas2020/matrix/internal/git";
export type { Branch, Commit, CommitFile, DeletedBranch, DeletedTag, FileDiff, FileStatus, RemoteBranch, Status as GitStatus } from "../bindings/github.com/vaclovas2020/matrix/internal/git";
export { Service as Term } from "../bindings/github.com/vaclovas2020/matrix/internal/terminal";
export { Service as LSP } from "../bindings/github.com/vaclovas2020/matrix/internal/lsp";
export type { ExitEvent as LspExitEvent, MessageEvent as LspMessageEvent } from "../bindings/github.com/vaclovas2020/matrix/internal/lsp";
export { Service as Shell } from "../bindings/github.com/vaclovas2020/matrix/internal/shell";
export type { Result as ExecResult } from "../bindings/github.com/vaclovas2020/matrix/internal/shell";
export { Service as Updates } from "../bindings/github.com/vaclovas2020/matrix/internal/update";
export type { Release, Status as UpdateStatus } from "../bindings/github.com/vaclovas2020/matrix/internal/update";
export { Service as Windows } from "../bindings/github.com/vaclovas2020/matrix/internal/window";
export { Service as Menu } from "../bindings/github.com/vaclovas2020/matrix/internal/menu";
export { Service as About } from "../bindings/github.com/vaclovas2020/matrix/internal/about";
export type { Info as AboutInfo } from "../bindings/github.com/vaclovas2020/matrix/internal/about";
export { Service as Plugins } from "../bindings/github.com/vaclovas2020/matrix/internal/plugins";
export type { Candidate as PluginCandidate, Listing as PluginListing, Plugin } from "../bindings/github.com/vaclovas2020/matrix/internal/plugins";
export { AgentState as McpAgentState, Service as MCP } from "../bindings/github.com/vaclovas2020/matrix/internal/mcp";
export type { Agent as McpAgent, AgentStatus as McpAgentStatus, Status as McpStatus, Tool as McpTool } from "../bindings/github.com/vaclovas2020/matrix/internal/mcp";
export { Service as Resources } from "../bindings/github.com/vaclovas2020/matrix/internal/resources";
export type { Sample as ResourceSample, Usage as ResourceUsage } from "../bindings/github.com/vaclovas2020/matrix/internal/resources";
export * as AppEvents from "../bindings/events";

/** Extracts a readable message from a rejected Wails call. */
export function errMsg(e: unknown): string {
  if (e instanceof Error) return e.message;
  if (typeof e === "object" && e && "message" in e) return String((e as { message: unknown }).message);
  return String(e);
}

export function basename(p: string): string {
  const parts = p.split("/").filter(Boolean);
  return parts.length ? parts[parts.length - 1] : "/";
}

export function dirname(p: string): string {
  const i = p.lastIndexOf("/");
  return i <= 0 ? "/" : p.slice(0, i);
}

/** Whether `path` is somewhere below the folder `dir`. */
export function isInside(path: string, dir: string): boolean {
  return path.startsWith(dir === "/" ? "/" : dir + "/");
}

export function joinPath(dir: string, name: string): string {
  return dir.endsWith("/") ? dir + name : `${dir}/${name}`;
}

/** Where the page loads an image file from (see remotefs.ImagePath). mtime makes a changed file load again. */
export function imageURL(connId: string, path: string, mtime: number): string {
  return `/_matrix/image?${new URLSearchParams({ conn: connId, path, v: String(mtime) })}`;
}

/** e.g. "512 B", "1.5 KB", "3.2 MB". */
export function formatSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1048576) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / 1048576).toFixed(1)} MB`;
}

export function uid(): string {
  return Math.random().toString(36).slice(2, 10) + Date.now().toString(36);
}
