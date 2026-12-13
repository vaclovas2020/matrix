import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, expect, it, vi } from "vitest";
import { Browser } from "@wailsio/runtime";
import { Updates, type Release } from "../api";
import { useApp } from "../store";
import { ChangelogView } from "./ChangelogView";

vi.mock("../buffers");
vi.mock("../terminals");
// A fresh read of the releases for each test.
vi.mock("../changelog", async (real) => {
  const mod = await real<typeof import("../changelog")>();
  return { ...mod, loadReleases: () => Updates.Releases().then((r) => r ?? []) };
});

const release = (version: string, notes = "", date = "2026-12-13T10:00:00Z"): Release => ({
  version,
  name: `Matrix ${version}`,
  date,
  notes,
  url: `https://github.com/vaclovas2020/matrix/releases/tag/v${version}`,
});

beforeEach(() => {
  useApp.setState(
    { ...useApp.getInitialState(), update: { version: "1.3.0", enabled: true, ready: "", busy: false }, changelogSince: "1.1.0" },
    true,
  );
});

it("shows the notes of each release, marking this version and those new since the update", async () => {
  vi.mocked(Updates.Releases).mockResolvedValue([
    release("1.3.0", "## What's Changed\n* Show image files in their tab by @me in https://github.com/vaclovas2020/matrix/pull/39"),
    release("1.2.0", "* Older change"),
    release("1.1.0", "* Even older", "not a date"),
  ]);
  render(<ChangelogView />);
  expect(screen.getByText("Loading…")).toBeInTheDocument();
  const heading = await screen.findByRole("heading", { name: "Matrix 1.3.0" });
  expect(heading.parentElement).toHaveTextContent("This version");
  expect(screen.getByRole("heading", { name: "Matrix 1.2.0" }).parentElement).toHaveTextContent("New");
  expect(screen.getByRole("heading", { name: "Matrix 1.1.0" }).parentElement).not.toHaveTextContent(/New|This version/);
  expect(screen.getByRole("heading", { name: "What's Changed" })).toBeInTheDocument();
  expect(screen.getByText(/Show image files in their tab/)).toBeInTheDocument();
});

it("opens links in the browser", async () => {
  vi.mocked(Updates.Releases).mockResolvedValue([release("1.3.0", "[the PR](https://github.com/vaclovas2020/matrix/pull/39) [here](#x)")]);
  const user = userEvent.setup();
  render(<ChangelogView />);
  await user.click(await screen.findByText("the PR"));
  expect(Browser.OpenURL).toHaveBeenCalledWith("https://github.com/vaclovas2020/matrix/pull/39");
  await user.click(screen.getByRole("link", { name: "Matrix 1.3.0" }));
  expect(Browser.OpenURL).toHaveBeenLastCalledWith("https://github.com/vaclovas2020/matrix/releases/tag/v1.3.0");
  await user.click(screen.getByText("here"));
  await user.click(screen.getByRole("heading", { name: "Release Notes" }));
  expect(Browser.OpenURL).toHaveBeenCalledTimes(2);
});

it("says when there are none", async () => {
  vi.mocked(Updates.Releases).mockResolvedValue([]);
  render(<ChangelogView />);
  expect(await screen.findByText("No releases yet.")).toBeInTheDocument();
});

it("says why they couldn't be loaded, and tries again", async () => {
  vi.mocked(Updates.Releases).mockRejectedValueOnce(new Error("GitHub answered 403 Forbidden"));
  vi.mocked(Updates.Releases).mockResolvedValueOnce([release("1.3.0", "Fixed")]);
  const user = userEvent.setup();
  render(<ChangelogView />);
  expect(await screen.findByText("Couldn’t load the release notes: GitHub answered 403 Forbidden")).toBeInTheDocument();
  await user.click(screen.getByRole("link", { name: "Open on GitHub" }));
  expect(Browser.OpenURL).toHaveBeenCalledWith("https://github.com/vaclovas2020/matrix/releases");
  await user.click(screen.getByRole("button", { name: "Try Again" }));
  expect(await screen.findByText("Fixed")).toBeInTheDocument();
});
