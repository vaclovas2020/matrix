import { expect, it } from "vitest";
import { fileIcon } from "./fileIcons";

it.each([
  ["main.go", "fileCode", "text-cyan-600"],
  ["App.TSX", "fileCode", "text-blue-600"],
  ["index.mjs", "fileCode", "text-yellow-600"],
  ["style.scss", "fileStyle", "text-pink-600"],
  ["config.json", "fileData", "text-yellow-600"],
  ["ci.yml", "fileData", "text-red-600"],
  ["notes.md", "fileMarkdown", "text-sky-600"],
  ["shot.PNG", "fileImage", "text-violet-600"],
  ["logo.svg", "fileImage", "text-amber-600"],
  ["build.sh", "terminal", "text-green-600"],
  ["backup.tar.gz", "fileArchive", "text-amber-600"],
  ["schema.sql", "fileDatabase", "text-amber-600"],
  ["id_ed25519.pub", "fileKey", "text-amber-600"],
  ["Inter.woff2", "fileFont", "text-fg-muted"],
  ["talk.mp4", "fileMedia", "text-pink-600"],
])("%s is %s", (name, icon, color) => {
  const got = fileIcon(name);
  expect(got.icon).toBe(icon);
  expect(got.color).toContain(color);
});

it.each([
  ["Dockerfile", "fileSettings"],
  ["Dockerfile.dev", "fileSettings"],
  ["api.dockerfile", "fileSettings"],
  ["Makefile", "fileSettings"],
  ["go.sum", "fileLock"],
  ["package-lock.json", "fileLock"],
  ["package.json", "fileData"],
  [".gitignore", "branch"],
  [".env", "fileSettings"],
  [".env.local", "fileSettings"],
  ["README.md", "fileInfo"],
  ["LICENSE", "fileText"],
  ["CLAUDE.md", "sparkle"],
])("knows %s by its name", (name, icon) => expect(fileIcon(name).icon).toBe(icon));

it.each(["notes", "data.unknownext", ".hidden", "trailing."])("shows %s as a plain file", (name) => {
  expect(fileIcon(name)).toEqual({ icon: "file", color: "text-fg-muted" });
});
