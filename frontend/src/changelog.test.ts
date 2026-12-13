import { beforeEach, describe, expect, it, vi } from "vitest";
import { Updates } from "./api";
import { LAST_VERSION_KEY, compareVersions, greetNewVersion, loadReleases } from "./changelog";
import { useApp } from "./store";
import { emit } from "./test/wails-runtime";

vi.mock("./buffers");
vi.mock("./terminals");

const state = useApp.getState;

beforeEach(() => {
  localStorage.clear();
  useApp.setState(useApp.getInitialState(), true);
});

it("compares versions part by part", () => {
  expect(compareVersions("1.10.0", "1.9.2")).toBeGreaterThan(0);
  expect(compareVersions("1.2.0", "1.2.0")).toBe(0);
  expect(compareVersions("0.9.1", "1.0.0")).toBeLessThan(0);
  expect(compareVersions("2", "1.9.9")).toBeGreaterThan(0);
});

it("reads the releases once, and again after a failure", async () => {
  vi.mocked(Updates.Releases).mockRejectedValueOnce(new Error("offline"));
  await expect(loadReleases()).rejects.toThrow("offline");
  vi.mocked(Updates.Releases).mockResolvedValue(null);
  expect(await loadReleases()).toEqual([]);
  expect(await loadReleases()).toEqual([]);
  expect(Updates.Releases).toHaveBeenCalledTimes(2);
});

describe("after an update", () => {
  it("opens the release notes once, marking what is new since the version before", () => {
    localStorage.setItem(LAST_VERSION_KEY, "1.2.0");
    greetNewVersion("1.3.0");
    expect(state()).toMatchObject({ pages: ["changelog"], active: "changelog", changelogSince: "1.2.0" });
    expect(localStorage.getItem(LAST_VERSION_KEY)).toBe("1.3.0");

    useApp.setState({ pages: [], active: null });
    greetNewVersion("1.3.0");
    expect(state().pages).toEqual([]);
  });

  it("knows an update from a version that kept no record, by the workspaces it kept", () => {
    localStorage.setItem("matrix.recent", "[]");
    greetNewVersion("1.3.0");
    expect(state()).toMatchObject({ pages: ["changelog"], changelogSince: null });
  });

  it("leaves a fresh install, an older version and development builds alone", () => {
    greetNewVersion("1.3.0");
    expect(localStorage.getItem(LAST_VERSION_KEY)).toBe("1.3.0");
    greetNewVersion("1.2.0");
    expect(localStorage.getItem(LAST_VERSION_KEY)).toBe("1.2.0");
    localStorage.setItem(LAST_VERSION_KEY, "garbage");
    greetNewVersion("1.3.0");
    greetNewVersion("dev");
    greetNewVersion("");
    expect(state().pages).toEqual([]);
    expect(localStorage.getItem(LAST_VERSION_KEY)).toBe("1.3.0");
  });
});

it("opens from the menu", async () => {
  await emit("menu:release-notes");
  expect(state()).toMatchObject({ pages: ["changelog"], active: "changelog" });
});
