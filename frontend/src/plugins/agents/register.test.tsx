import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { Term } from "../../api";
import { useApp } from "../../store";
import * as terminals from "../../terminals";
import { remote, target } from "../../test/fixtures";
import { createAPI } from "../api";
import { labelText, removeContributions, useContributions } from "../registry";
import { createAgent } from "./cli";
import { registerAgent } from "./register";

vi.mock("../../buffers");
vi.mock("../../terminals");

const agent = createAgent({
  name: "Agent Smith",
  shortName: "Smith",
  command: "smith",
  paths: [],
  installCommand: "get smith",
  installed: "/smith",
  resumeArgs: (id) => id,
  tag: "smith",
  icon: "sparkle",
  iconClass: "text-green-400",
  list: async () => [],
  deleteSession: async () => {},
  deleteSessions: async () => 0,
});

beforeEach(() => {
  vi.mocked(Term.Open).mockResolvedValue(undefined);
  vi.mocked(terminals.create).mockReturnValue({ cols: 80, rows: 24 });
  useApp.setState({ ...useApp.getInitialState(), conn: remote, target, root: "/repo" }, true);
  registerAgent(createAPI("smith", []), agent);
});
afterEach(() => removeContributions("smith"));

it("adds a view, two buttons and a new session, named after the agent", async () => {
  const { sidebarViews, statusItems, terminalButtons, sessionOptions } = useContributions.getState();
  const local = { connId: "local", root: "/repo", remote: false, where: "this Mac" };
  expect(sidebarViews).toMatchObject([{ id: "smith", title: "Smith", icon: "sparkle" }]);
  expect(statusItems).toMatchObject([{ id: "smith", label: "Agent Smith" }]);
  expect(terminalButtons).toMatchObject([{ id: "smith", label: "Agent Smith", iconClass: "text-green-400" }]);
  expect(sessionOptions).toMatchObject([{ id: "smith", label: "New Agent Smith Session", iconClass: "text-green-400" }]);
  expect(labelText(statusItems[0].title, local)).toBe("Run Agent Smith locally");
  expect(labelText(terminalButtons[0].title, { ...local, remote: true })).toBe("Run Agent Smith on the remote host");
  expect(labelText(sessionOptions[0].detail, local)).toBe("Agent Smith on this Mac");
  for (const item of [statusItems[0], terminalButtons[0], sessionOptions[0]]) await item.run();
  expect(useApp.getState().terms.map((t) => t.place)).toEqual(["editor", "panel", "editor"]);
});
