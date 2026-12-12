import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, expect, it } from "vitest";
import { useApp } from "../store";
import { ActivityBar } from "./ActivityBar";

beforeEach(() => useApp.setState(useApp.getInitialState(), true));

const pressed = () => screen.queryAllByRole("button", { pressed: true }).map((b) => b.title);

it("switches views, and hides the sidebar when the current one is clicked again", async () => {
  render(<ActivityBar />);
  expect(pressed()).toEqual(["Files"]);
  await userEvent.click(screen.getByRole("button", { name: "Git" }));
  expect(useApp.getState()).toMatchObject({ sidebarView: "git", sidebarOpen: true });
  expect(pressed()).toEqual(["Git"]);
  await userEvent.click(screen.getByRole("button", { name: "Git" }));
  expect(useApp.getState().sidebarOpen).toBe(false);
  expect(pressed()).toEqual([]);
});

it("hides and shows the sidebar without changing the view", async () => {
  useApp.setState({ sidebarView: "git" });
  render(<ActivityBar />);
  await userEvent.click(screen.getByRole("button", { name: "Hide sidebar" }));
  expect(useApp.getState()).toMatchObject({ sidebarView: "git", sidebarOpen: false });
  await userEvent.click(screen.getByRole("button", { name: "Show sidebar" }));
  expect(useApp.getState()).toMatchObject({ sidebarView: "git", sidebarOpen: true });
});

it("shows the Claude sessions", async () => {
  render(<ActivityBar />);
  await userEvent.click(screen.getByRole("button", { name: "Claude" }));
  expect(useApp.getState()).toMatchObject({ sidebarView: "claude", sidebarOpen: true });
  expect(pressed()).toEqual(["Claude"]);
});
