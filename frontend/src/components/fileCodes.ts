// How git's one-letter file status codes are shown in the git panel and the file tree.

const green = "text-green-700 dark:text-green-500";
const amber = "text-amber-700 dark:text-amber-400";
const codes: Record<string, { label: string; color: string; letter?: string }> = {
  "?": { label: "Untracked", color: green, letter: "U" },
  A: { label: "Added", color: green },
  M: { label: "Modified", color: amber },
  T: { label: "Type changed", color: amber },
  D: { label: "Deleted", color: "text-danger" },
  R: { label: "Renamed", color: "text-sky-600 dark:text-sky-400" },
  C: { label: "Copied", color: "text-sky-600 dark:text-sky-400" },
  "!": { label: "Conflict", color: "text-danger" },
};

/** Label, colour class and letter to show for a status code. */
export function fileCode(code: string): { label: string; color: string; letter: string } {
  const { label, color, letter = code } = codes[code] ?? { label: code, color: "text-fg-muted" };
  return { label, color, letter };
}
