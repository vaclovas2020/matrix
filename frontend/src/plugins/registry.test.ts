import { afterEach, expect, it } from "vitest";
import { contribute, labelText, removeContributions, shownView, useContributions } from "./registry";

const ws = { connId: "c1", root: "/repo", remote: true, where: "me@box" };
const view = (id: string) => ({ id, title: id, icon: "folder", render: () => null });

afterEach(() => useContributions.setState(useContributions.getInitialState(), true));

it("adds what a plugin contributes, and takes it away again", () => {
  const remove = contribute("statusItems", "a", { id: "x", label: "X", run: () => {} });
  contribute("statusItems", "b", { id: "y", label: "Y", run: () => {} });
  expect(useContributions.getState().statusItems.map((i) => [i.id, i.plugin])).toEqual([
    ["x", "a"],
    ["y", "b"],
  ]);
  remove();
  remove();
  expect(useContributions.getState().statusItems.map((i) => i.id)).toEqual(["y"]);
});

it("refuses an id that is taken", () => {
  contribute("sidebarViews", "a", view("tools"));
  expect(() => contribute("sidebarViews", "b", view("tools"))).toThrow('already uses the id "tools"');
  expect(() => contribute("sidebarViews", "b", view("git"))).toThrow("already uses");
  // Other kinds have ids of their own.
  expect(() => contribute("sessionOptions", "b", { id: "tools", label: "T", run: () => {} })).not.toThrow();
});

it("takes away everything a plugin added", () => {
  contribute("sidebarViews", "a", view("v"));
  contribute("statusItems", "a", { id: "s", label: "S", run: () => {} });
  contribute("terminalButtons", "a", { id: "t", label: "T", run: () => {} });
  contribute("sessionOptions", "a", { id: "o", label: "O", run: () => {} });
  contribute("sessionOptions", "b", { id: "kept", label: "K", run: () => {} });
  contribute("pages", "a", { id: "p", title: "P", render: () => null });
  removeContributions("a");
  const s = useContributions.getState();
  expect([s.sidebarViews, s.statusItems, s.terminalButtons, s.pages].flat()).toEqual([]);
  expect(s.sessionOptions.map((o) => o.id)).toEqual(["kept"]);
});

it("reads labels for the workspace", () => {
  expect(labelText("Plain", ws)).toBe("Plain");
  expect(labelText(({ where }) => `On ${where}`, ws)).toBe("On me@box");
  expect(labelText(undefined, ws)).toBe("");
});

it("shows the files in place of a view that isn't there", () => {
  expect(shownView("git", [])).toBe("git");
  expect(shownView("claude", [{ id: "claude" }])).toBe("claude");
  expect(shownView("claude", [])).toBe("files");
});
