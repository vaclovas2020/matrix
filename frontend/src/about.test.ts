import { expect, it, vi } from "vitest";
import { aboutInfo, aboutText, versionLabel } from "./about";
import { About, type AboutInfo } from "./api";
import { useApp } from "./store";
import { emit } from "./test/wails-runtime";

vi.mock("./buffers");
vi.mock("./terminals");

const release: AboutInfo = { version: "1.3.0", build: "", wails: "v3.1.0", go: "1.27.5", os: "macOS 27.2", arch: "Apple silicon" };

it("names the version, and says when it is a development build", () => {
  expect(versionLabel(release)).toBe("1.3.0");
  expect(versionLabel({ ...release, build: "dev" })).toBe("1.3.0 (dev)");
  expect(versionLabel({ ...release, version: "", build: "dev" })).toBe("dev");
  expect(versionLabel({ ...release, version: "" })).toBe("unknown");
});

it("puts the details in a few lines for a bug report", () => {
  expect(aboutText(release)).toBe("Matrix 1.3.0\nWails v3.1.0\nGo 1.27.5\nmacOS 27.2 (Apple silicon)");
  expect(aboutText({ ...release, wails: "", build: "dev" })).toBe("Matrix 1.3.0 (dev)\nGo 1.27.5\nmacOS 27.2 (Apple silicon)");
});

it("asks the backend once, and again after it failed", async () => {
  vi.mocked(About.Info).mockRejectedValueOnce(new Error("no backend"));
  expect(await aboutInfo()).toBeNull();
  vi.mocked(About.Info).mockResolvedValue(release);
  expect(await aboutInfo()).toEqual(release);
  expect(await aboutInfo()).toEqual(release);
  expect(About.Info).toHaveBeenCalledTimes(2);
});

it("opens the tab from the menu", async () => {
  await emit("menu:about");
  expect(useApp.getState()).toMatchObject({ pages: ["about"], active: "about" });
});
