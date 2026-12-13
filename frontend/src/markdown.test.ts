import { describe, expect, it } from "vitest";
import { isMarkdown, linkAction, renderMarkdown, resolveLink, slug } from "./markdown";

const render = (text: string) => renderMarkdown(text, "/repo/docs/guide.md", "/repo", (p) => `img:${p}`);

it("knows markdown files", () => {
  expect(isMarkdown("/a/README.md")).toBe(true);
  expect(isMarkdown("/a/notes.MARKDOWN")).toBe(true);
  expect(isMarkdown("/a/page.mdx")).toBe(false);
  expect(isMarkdown("/a/md")).toBe(false);
});

it("makes heading ids as GitHub does", () => {
  expect(slug("Getting Started!")).toBe("getting-started");
  expect(slug(" Über  uns ")).toBe("über--uns");
  expect(slug("v1.2 — notes_x")).toBe("v12--notes_x");
});

describe("resolveLink", () => {
  it.each([
    ["other.md", "/repo/docs/other.md"],
    ["./img/a.png", "/repo/docs/img/a.png"],
    ["../README.md#install", "/repo/README.md"],
    ["/CONTRIBUTING.md?plain=1", "/repo/CONTRIBUTING.md"],
    ["my%20notes.md", "/repo/docs/my notes.md"],
    ["bad%zz.md", "/repo/docs/bad%zz.md"],
    ["../../../../etc/hosts", "/etc/hosts"],
  ])("%s is %s", (href, want) => expect(resolveLink("/repo/docs/guide.md", href, "/repo")).toBe(want));

  it("takes a path from the root of the disk without a workspace", () => {
    expect(resolveLink("/repo/docs/guide.md", "/x.md", null)).toBe("/x.md");
  });
});

describe("renderMarkdown", () => {
  it("renders GitHub-flavoured markdown", () => {
    const html = render("# Title\n\n| a | b |\n|---|---|\n| 1 | 2 |\n\n- [x] done\n\n~~old~~");
    expect(html).toContain('<h1 id="user-content-title">Title</h1>');
    expect(html).toContain("<table>");
    expect(html).toContain('type="checkbox"');
    expect(html).toContain("<del>old</del>");
  });

  it("numbers headings that repeat", () => {
    expect(render("## Notes\n## Notes\n## Notes")).toMatch(/user-content-notes".*user-content-notes-1".*user-content-notes-2"/s);
  });

  it("never lets the file run scripts", () => {
    const html = render(
      '<script>alert(1)</script>\n\n<img src="x.png" onerror="alert(2)">\n\n[click](javascript:alert(3))\n\n<iframe src="https://example.com"></iframe>\n\n<a href="#" onclick="alert(4)">a</a>',
    );
    expect(html).not.toMatch(/<script|onerror|javascript:|<iframe|onclick/i);
  });

  it("loads images with a path from the workspace, and others as they are", () => {
    const html = render("![a](./shot.png) ![b](/logo.png) ![c](https://example.com/c.png) ![d](data:image/png;base64,AA==)");
    expect(html).toContain('src="img:/repo/docs/shot.png"');
    expect(html).toContain('src="img:/repo/logo.png"');
    expect(html).toContain('src="https://example.com/c.png"');
    expect(html).toContain('src="data:image/png;base64,AA=="');
  });
});

describe("linkAction", () => {
  const action = (href: string) => linkAction("/repo/docs/guide.md", href, "/repo");

  it("scrolls to a heading", () => {
    expect(action("#getting-started")).toEqual({ kind: "heading", id: "user-content-getting-started" });
    expect(action("#%C3%BCber")).toEqual({ kind: "heading", id: "user-content-über" });
    expect(action("#%zz")).toEqual({ kind: "heading", id: "user-content-%zz" });
  });

  it("opens web pages and mail in the browser", () => {
    expect(action("https://example.com/x")).toEqual({ kind: "browser", url: "https://example.com/x" });
    expect(action("mailto:me@example.com")).toEqual({ kind: "browser", url: "mailto:me@example.com" });
  });

  it("opens other files of the workspace", () => {
    expect(action("../README.md")).toEqual({ kind: "file", path: "/repo/README.md" });
  });

  it("goes nowhere else", () => {
    for (const href of ["", "javascript:alert(1)", "file:///etc/passwd", "//example.com/x"]) expect(action(href)).toEqual({ kind: "none" });
  });
});
