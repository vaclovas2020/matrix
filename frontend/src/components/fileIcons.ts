// Which icon, in which colour, the file tree shows for a file: by its name, or else by its
// extension. The colour tells languages apart, roughly in each one's own colour.
import type { IconName } from "./ui";

export interface FileIcon {
  icon: IconName;
  color: string;
}

const blue = "text-blue-600 dark:text-blue-400";
const sky = "text-sky-600 dark:text-sky-400";
const cyan = "text-cyan-600 dark:text-cyan-400";
const teal = "text-teal-600 dark:text-teal-400";
const green = "text-green-600 dark:text-green-500";
const yellow = "text-yellow-600 dark:text-yellow-400";
const amber = "text-amber-600 dark:text-amber-400";
const orange = "text-orange-600 dark:text-orange-400";
const red = "text-red-600 dark:text-red-400";
const pink = "text-pink-600 dark:text-pink-400";
const purple = "text-purple-600 dark:text-purple-400";
const violet = "text-violet-600 dark:text-violet-400";
const indigo = "text-indigo-600 dark:text-indigo-400";
const gray = "text-fg-muted";

const icon = (name: IconName, color: string): FileIcon => ({ icon: name, color });

/** Files known by their whole name, lower case. */
const byName: Record<string, FileIcon> = {
  dockerfile: icon("fileSettings", sky),
  "docker-compose.yml": icon("fileSettings", sky),
  "docker-compose.yaml": icon("fileSettings", sky),
  "compose.yml": icon("fileSettings", sky),
  "compose.yaml": icon("fileSettings", sky),
  makefile: icon("fileSettings", orange),
  justfile: icon("fileSettings", orange),
  "taskfile.yml": icon("fileSettings", teal),
  procfile: icon("fileSettings", violet),
  vagrantfile: icon("fileSettings", blue),
  gemfile: icon("fileSettings", red),
  ".editorconfig": icon("fileSettings", gray),
  ".npmrc": icon("fileSettings", red),
  ".nvmrc": icon("fileSettings", green),
  ".prettierrc": icon("fileSettings", pink),
  ".eslintrc": icon("fileSettings", violet),
  ".gitignore": icon("branch", orange),
  ".gitattributes": icon("branch", orange),
  ".gitmodules": icon("branch", orange),
  ".gitkeep": icon("branch", orange),
  ".dockerignore": icon("fileSettings", sky),
  "go.mod": icon("fileCode", cyan),
  "go.sum": icon("fileLock", cyan),
  "go.work": icon("fileCode", cyan),
  "package.json": icon("fileData", green),
  "package-lock.json": icon("fileLock", red),
  "yarn.lock": icon("fileLock", blue),
  "pnpm-lock.yaml": icon("fileLock", amber),
  "bun.lockb": icon("fileLock", gray),
  "cargo.toml": icon("fileSettings", orange),
  "cargo.lock": icon("fileLock", orange),
  "gemfile.lock": icon("fileLock", red),
  "composer.lock": icon("fileLock", indigo),
  "poetry.lock": icon("fileLock", blue),
  "uv.lock": icon("fileLock", violet),
  "flake.lock": icon("fileLock", sky),
  "tsconfig.json": icon("fileSettings", blue),
  "jsconfig.json": icon("fileSettings", yellow),
  readme: icon("fileInfo", sky),
  "readme.md": icon("fileInfo", sky),
  "readme.txt": icon("fileInfo", sky),
  license: icon("fileText", amber),
  "license.md": icon("fileText", amber),
  "license.txt": icon("fileText", amber),
  copying: icon("fileText", amber),
  "claude.md": icon("sparkle", orange),
  "agents.md": icon("sparkle", orange),
};

/** Files known by their extension, lower case and without the dot. */
const byExtension: Record<string, FileIcon> = {};
const add = (exts: string, i: FileIcon) => exts.split(" ").forEach((e) => (byExtension[e] = i));

add("ts tsx mts cts", icon("fileCode", blue));
add("js jsx mjs cjs", icon("fileCode", yellow));
add("go", icon("fileCode", cyan));
add("py pyi pyw", icon("fileCode", sky));
add("rs", icon("fileCode", orange));
add("java", icon("fileCode", red));
add("kt kts", icon("fileCode", violet));
add("swift", icon("fileCode", orange));
add("c h", icon("fileCode", blue));
add("cpp cc cxx hpp hh hxx", icon("fileCode", indigo));
add("m mm", icon("fileCode", blue));
add("cs fs", icon("fileCode", purple));
add("rb erb", icon("fileCode", red));
add("php", icon("fileCode", indigo));
add("lua", icon("fileCode", blue));
add("dart", icon("fileCode", cyan));
add("scala sc", icon("fileCode", red));
add("ex exs heex", icon("fileCode", purple));
add("erl hrl", icon("fileCode", red));
add("hs", icon("fileCode", violet));
add("clj cljs edn", icon("fileCode", green));
add("zig", icon("fileCode", amber));
add("nim", icon("fileCode", yellow));
add("jl", icon("fileCode", purple));
add("r", icon("fileCode", blue));
add("pl pm", icon("fileCode", sky));
add("groovy gradle", icon("fileCode", teal));
add("vue", icon("fileCode", green));
add("svelte", icon("fileCode", orange));
add("astro", icon("fileCode", orange));
add("html htm xhtml", icon("fileCode", orange));
add("xml xsd xsl plist", icon("fileCode", amber));
add("graphql gql", icon("fileCode", pink));
add("proto", icon("fileCode", teal));
add("tf tfvars hcl", icon("fileCode", violet));
add("nix", icon("fileCode", sky));
add("css", icon("fileStyle", blue));
add("scss sass", icon("fileStyle", pink));
add("less", icon("fileStyle", indigo));
add("json jsonc json5", icon("fileData", yellow));
add("yaml yml", icon("fileData", red));
add("toml", icon("fileSettings", gray));
add("ini cfg conf properties env", icon("fileSettings", gray));
add("md markdown mdx", icon("fileMarkdown", sky));
add("txt log rst adoc text", icon("fileText", gray));
add("pdf", icon("fileText", red));
add("doc docx rtf odt pages", icon("fileText", blue));
add("csv tsv xls xlsx ods numbers", icon("fileText", green));
add("png jpg jpeg gif webp bmp ico avif tif tiff heic psd", icon("fileImage", violet));
add("svg", icon("fileImage", amber));
add("mp3 wav flac ogg m4a aac mp4 mov mkv webm avi", icon("fileMedia", pink));
add("zip tar gz tgz bz2 xz 7z rar zst jar war dmg pkg iso", icon("fileArchive", amber));
add("sh bash zsh fish ksh ps1 bat cmd", icon("terminal", green));
add("sql db sqlite sqlite3", icon("fileDatabase", amber));
add("pem key crt cer csr p12 pfx pub gpg asc", icon("fileKey", amber));
add("ttf otf woff woff2", icon("fileFont", gray));
add("lock", icon("fileLock", gray));

const plain = icon("file", gray);

/** The icon for a file named `name`. */
export function fileIcon(name: string): FileIcon {
  const lower = name.toLowerCase();
  const known = byName[lower];
  if (known) return known;
  // .env, .env.local, .env.production…
  if (lower === ".env" || lower.startsWith(".env.")) return icon("fileSettings", yellow);
  if (lower.startsWith("dockerfile.") || lower.endsWith(".dockerfile")) return byName.dockerfile;
  const dot = lower.lastIndexOf(".");
  return (dot > 0 && byExtension[lower.slice(dot + 1)]) || plain;
}
