// Turns a markdown file into HTML for its preview. The HTML is sanitised: the preview runs
// inside the app, which can reach files and terminals, so a file must never run scripts.
import DOMPurify from "dompurify";
import { marked } from "marked";
import { dirname, joinPath } from "./api";

/** Files the preview is for. */
export const isMarkdown = (path: string) => /\.(md|markdown)$/i.test(path);

/** Ids of headings carry this, so they can't clash with the app's own, as on GitHub. */
export const HEADING_ID_PREFIX = "user-content-";

/** Has a scheme, like https: or data:, or is protocol-relative: not a path. */
const isURL = (href: string) => /^[a-z][a-z0-9+.-]*:/i.test(href) || href.startsWith("//");

/** A heading's id as GitHub makes it: "Getting Started!" is "getting-started". */
export function slug(text: string): string {
  return text
    .trim()
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s_-]/gu, "")
    .replace(/\s/g, "-");
}

/**
 * The file a link in `file` points to: relative to the file's folder, or, when it starts with
 * "/", to the workspace root (as GitHub does for the repository). Without "?…" and "#…".
 */
export function resolveLink(file: string, href: string, root: string | null): string {
  let p = href.replace(/[?#].*$/, "");
  try {
    p = decodeURIComponent(p);
  } catch {
    // Left as it is.
  }
  const full = p.startsWith("/") ? (root ? joinPath(root, p.slice(1)) : p) : joinPath(dirname(file), p);
  const parts: string[] = [];
  for (const part of full.split("/")) {
    if (part === "..") parts.pop();
    else if (part && part !== ".") parts.push(part);
  }
  return "/" + parts.join("/");
}

/**
 * HTML of the markdown text of `file`, safe to show. Headings get ids for "#…" links. Images
 * with a path are loaded from `imageSrc`, which is given the file they point to.
 */
export function renderMarkdown(text: string, file: string, root: string | null, imageSrc: (path: string) => string): string {
  const html = DOMPurify.sanitize(marked.parse(text, { async: false, gfm: true }), { USE_PROFILES: { html: true } });
  const template = document.createElement("template");
  template.innerHTML = html;
  const seen = new Map<string, number>();
  for (const h of template.content.querySelectorAll("h1, h2, h3, h4, h5, h6")) {
    const base = slug(h.textContent ?? "");
    const n = seen.get(base) ?? 0;
    seen.set(base, n + 1);
    h.id = HEADING_ID_PREFIX + (n ? `${base}-${n}` : base);
  }
  for (const img of template.content.querySelectorAll("img")) {
    const src = img.getAttribute("src");
    if (src && !isURL(src)) img.setAttribute("src", imageSrc(resolveLink(file, src, root)));
  }
  return template.innerHTML;
}

/** What following a link in the preview does. */
export type LinkAction = { kind: "heading"; id: string } | { kind: "browser"; url: string } | { kind: "file"; path: string } | { kind: "none" };

export function linkAction(file: string, href: string, root: string | null): LinkAction {
  if (href.startsWith("#")) {
    let id = href.slice(1);
    try {
      id = decodeURIComponent(id);
    } catch {
      // Left as it is.
    }
    return { kind: "heading", id: HEADING_ID_PREFIX + id };
  }
  if (/^(https?|mailto):/i.test(href)) return { kind: "browser", url: href };
  // Other schemes, such as javascript: or file:, go nowhere.
  if (!href || isURL(href)) return { kind: "none" };
  return { kind: "file", path: resolveLink(file, href, root) };
}
