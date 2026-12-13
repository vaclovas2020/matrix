import { describe, expect, it } from "vitest";
import { basename, dirname, errMsg, formatSize, imageURL, isInside, joinPath, uid } from "./api";

describe("paths", () => {
  it.each([
    ["/a/b.txt", "b.txt"],
    ["/a/b/", "b"],
    ["b.txt", "b.txt"],
    ["/", "/"],
  ])("basename(%s) is %s", (path, want) => expect(basename(path)).toBe(want));

  it.each([
    ["/a/b.txt", "/a"],
    ["/a", "/"],
    ["/", "/"],
  ])("dirname(%s) is %s", (path, want) => expect(dirname(path)).toBe(want));

  it("joins without doubling the slash of the root folder", () => {
    expect(joinPath("/a", "b")).toBe("/a/b");
    expect(joinPath("/", "b")).toBe("/b");
  });

  it("isInside only matches whole folder names", () => {
    expect(isInside("/a/b/c", "/a")).toBe(true);
    expect(isInside("/ab/c", "/a")).toBe(false);
    expect(isInside("/a", "/a")).toBe(false);
    expect(isInside("/a", "/")).toBe(true);
  });
});

describe("errMsg", () => {
  it("reads errors, error-like objects and anything else", () => {
    expect(errMsg(new Error("boom"))).toBe("boom");
    expect(errMsg({ message: "from Go" })).toBe("from Go");
    expect(errMsg("plain")).toBe("plain");
    expect(errMsg(undefined)).toBe("undefined");
  });
});

it("uid doesn't repeat", () => {
  expect(new Set(Array.from({ length: 1000 }, uid)).size).toBe(1000);
});

it("gives an image file a URL that changes with the file", () => {
  expect(imageURL("c1", "/repo/a b.png", 7)).toBe("/_matrix/image?conn=c1&path=%2Frepo%2Fa+b.png&v=7");
});

it.each([
  [512, "512 B"],
  [1536, "1.5 KB"],
  [3355443, "3.2 MB"],
])("formatSize(%i) is %s", (bytes, want) => expect(formatSize(bytes)).toBe(want));
