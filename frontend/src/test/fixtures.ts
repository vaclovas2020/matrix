import type { Branch, Commit, ConnectionInfo, Entry, FileContent, FileStatus, GitStatus } from "../api";
import type { OpenFile, Target, TermTab } from "../store";

export const target: Target = { host: "box", user: "me", port: 22 };
export const remote: ConnectionInfo = { id: "c1", label: "me@box", host: "box", user: "me", port: 22, home: "/home/me" };

export const openFileTab = (path: string, over: Partial<OpenFile> = {}): OpenFile => ({
  path,
  name: path.split("/").pop()!,
  mtime: 1,
  dirty: false,
  ...over,
});

export const termTab = (id: string, over: Partial<TermTab> = {}): TermTab => ({
  id,
  kind: "remote",
  title: id,
  exited: false,
  place: "panel",
  ...over,
});

export const content = (text: string, over: Partial<FileContent> = {}): FileContent => ({
  path: "",
  content: text,
  mtime: 1,
  size: text.length,
  binary: false,
  tooLarge: false,
  image: false,
  ...over,
});

export const entry = (path: string, isDir = false): Entry => ({
  name: path.split("/").pop()!,
  path,
  isDir,
  isSymlink: false,
  size: 0,
  mtime: 1,
  mode: 0o644,
});

export const change = (path: string, over: Partial<FileStatus> = {}): FileStatus => ({
  path,
  origPath: "",
  index: "",
  worktree: "",
  conflict: false,
  ...over,
});

export const branch = (name: string, isRemote = false, isDefault = false, isTag = false): Branch => ({
  name,
  remote: isRemote,
  default: isDefault,
  tag: isTag,
});

export const tag = (name: string): Branch => branch(name, false, false, true);

/** A clean repository on main, level with its upstream. */
export const gitStatus = (over: Partial<GitStatus> = {}): GitStatus => ({
  repo: true,
  root: "/repo",
  branch: "main",
  tag: "",
  commit: "abc1234",
  upstream: "origin/main",
  ahead: 0,
  behind: 0,
  hasRemote: true,
  operation: "",
  files: [],
  ignored: [],
  ...over,
});

/** A promise that the test settles itself. */
export function deferred() {
  let resolve!: () => void;
  let reject!: (reason: Error) => void;
  const promise = new Promise<void>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

export const commitEntry = (subject: string, over: Partial<Commit> = {}): Commit => ({
  hash: `${subject}`.padEnd(40, "0"),
  shortHash: subject.slice(0, 7),
  author: "Ada",
  email: "ada@example.com",
  time: Math.floor(Date.now() / 1000) - 3600,
  subject,
  body: "",
  refs: [],
  ...over,
});
