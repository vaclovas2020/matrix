import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, expect, it, vi } from "vitest";
import { Browser, Clipboard } from "@wailsio/runtime";
import { About, Updates, type AboutInfo } from "../api";
import { useApp } from "../store";
import { AboutView } from "./AboutView";

vi.mock("../buffers");
vi.mock("../terminals");

const info: AboutInfo = { version: "1.3.0", build: "dev", wails: "v3.1.0", go: "1.27.5", os: "macOS 27.2", arch: "Apple silicon" };
const update = (over: Partial<ReturnType<typeof useApp.getState>["update"]>) =>
  useApp.setState({ update: { version: "1.3.0", enabled: true, ready: "", busy: false, ...over } });

beforeEach(() => {
  useApp.setState(useApp.getInitialState(), true);
  vi.mocked(About.Info).mockResolvedValue(info);
});

it("shows the version and what the build was made with", async () => {
  render(<AboutView />);
  expect(await screen.findByText("Version 1.3.0 (dev)")).toBeInTheDocument();
  expect(screen.getByText("v3.1.0")).toBeInTheDocument();
  expect(screen.getByText("1.27.5")).toBeInTheDocument();
  expect(screen.getByText("macOS 27.2 (Apple silicon)")).toBeInTheDocument();
  expect(screen.getByText("Updates are turned off in development builds.")).toBeInTheDocument();
});

it("copies the details", async () => {
  const user = userEvent.setup();
  render(<AboutView />);
  await user.click(await screen.findByRole("button", { name: "Copy Details" }));
  expect(Clipboard.SetText).toHaveBeenCalledWith("Matrix 1.3.0 (dev)\nWails v3.1.0\nGo 1.27.5\nmacOS 27.2 (Apple silicon)");
  expect(await screen.findByRole("button", { name: "Copied" })).toBeInTheDocument();
  await vi.waitFor(() => expect(screen.getByRole("button", { name: "Copy Details" })).toBeInTheDocument(), { timeout: 2500 });
});

it("opens its links in the browser, and the release notes in a tab", async () => {
  const user = userEvent.setup();
  render(<AboutView />);
  await user.click(screen.getByRole("button", { name: "GitHub" }));
  expect(Browser.OpenURL).toHaveBeenCalledWith("https://github.com/vaclovas2020/matrix");
  await user.click(screen.getByRole("button", { name: "Release Notes" }));
  expect(useApp.getState()).toMatchObject({ pages: ["changelog"], active: "changelog" });
});

it("checks for updates", async () => {
  update({});
  vi.mocked(Updates.CheckNow).mockResolvedValue({ version: "1.3.0", enabled: true, readyVersion: "" });
  const user = userEvent.setup();
  render(<AboutView />);
  await user.click(screen.getByRole("button", { name: "Check for Updates" }));
  expect(Updates.CheckNow).toHaveBeenCalled();
});

it("says while it is checking", () => {
  update({ busy: true });
  render(<AboutView />);
  expect(screen.getByRole("button", { name: "Checking for Updates…" })).toBeDisabled();
});

it("offers to restart into an update that is ready", async () => {
  update({ ready: "1.4.0" });
  const user = userEvent.setup();
  render(<AboutView />);
  await user.click(screen.getByRole("button", { name: "Restart to Update to 1.4.0" }));
  expect(useApp.getState().dialog).toMatchObject({ title: "Restart to update to Matrix 1.4.0?" });
});
