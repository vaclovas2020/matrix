import { Window } from "@wailsio/runtime";
import { beforeEach, expect, it, vi } from "vitest";
import { contribute } from "./plugins/registry";
import { useApp } from "./store";
import { openFileTab, remote, target, termTab } from "./test/fixtures";
import { syncWindowTitle, windowTitle } from "./title";

vi.mock("./buffers");
vi.mock("./terminals");

const local = { id: "local", label: "This Mac", host: "", user: "", port: 0, home: "" };
const title = (over: Partial<ReturnType<typeof useApp.getState>>) => windowTitle({ ...useApp.getInitialState(), ...over });

beforeEach(() => {
  useApp.setState(useApp.getInitialState(), true);
  vi.mocked(Window.SetTitle).mockClear();
});

it("names the tab in front and where the workspace is", () => {
  expect(title({})).toBe("Matrix");
  expect(title({ conn: remote, target })).toBe("me@box — Matrix");
  expect(title({ conn: remote, target, root: "/srv/app" })).toBe("me@box:/srv/app — Matrix");
  expect(title({ conn: local, root: "/Users/me/notes", files: [openFileTab("/Users/me/notes/a.md")], active: "/Users/me/notes/a.md" })).toBe(
    "a.md — /Users/me/notes — Matrix",
  );
  expect(title({ conn: remote, target, root: "/srv/app", terms: [termTab("t1", { title: "claude", place: "editor" })], active: "term:t1" })).toBe(
    "claude — me@box:/srv/app — Matrix",
  );
  expect(title({ conn: local, root: "/Users/me/notes", pages: ["about"], active: "about" })).toBe("About Matrix — /Users/me/notes — Matrix");
  expect(title({ pages: ["changelog"], active: "changelog" })).toBe("Release Notes — Matrix");
  const remove = contribute("pages", "p", { id: "graphs", title: "Graphs", render: () => null });
  expect(title({ pages: ["page:graphs"], active: "page:graphs" })).toBe("Graphs — Matrix");
  remove();
  expect(title({ conn: remote, target, root: "/srv/app", blanks: ["new:1"], active: "new:1" })).toBe("New Tab — me@box:/srv/app — Matrix");
  // The connection dropped: the host is still named.
  expect(title({ target, root: "/srv/app" })).toBe("box:/srv/app — Matrix");
});

it("gives the window the title when it changes, and only then", () => {
  useApp.setState({ conn: remote, target, root: "/srv/app" });
  expect(Window.SetTitle).toHaveBeenLastCalledWith("me@box:/srv/app — Matrix");
  const calls = vi.mocked(Window.SetTitle).mock.calls.length;
  useApp.setState({ cursor: { line: 2, col: 1 } });
  syncWindowTitle();
  expect(Window.SetTitle).toHaveBeenCalledTimes(calls);
  useApp.setState({ conn: null, target: null, root: null });
  expect(Window.SetTitle).toHaveBeenLastCalledWith("Matrix");
});

it("does without a window", () => {
  vi.mocked(Window.SetTitle).mockRejectedValueOnce(new Error("no window"));
  expect(() => useApp.setState({ conn: remote, target, root: "/elsewhere" })).not.toThrow();
});
