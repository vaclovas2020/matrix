import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, expect, it, vi } from "vitest";
import { useApp } from "../store";
import { openFileTab } from "../test/fixtures";
import { LanguageStatus, describe as describeServer } from "./LanguageStatus";
import { retry, useLanguageServers, type ServerStatus } from "./servers";

vi.mock("./servers", async (real) => ({ ...(await real<typeof import("./servers")>()), retry: vi.fn<(key: string) => void>() }));

const server = (over: Partial<ServerStatus> = {}): ServerStatus => ({ key: "k", name: "gopls", state: "ready", where: "me@box", error: "", runtime: "local", docker: false, ...over });

beforeEach(() => {
  useApp.setState({ ...useApp.getInitialState(), files: [openFileTab("/repo/a.go"), openFileTab("/repo/b.go")] });
  useLanguageServers.setState({ servers: [], problems: {} });
});

it("shows nothing while there are no problems", () => {
  useLanguageServers.setState({ servers: [server()] });
  const { container } = render(<LanguageStatus />);
  expect(container).toBeEmptyDOMElement();
});

it("counts the errors and warnings of the open files", () => {
  useLanguageServers.setState({
    servers: [server(), server({ key: "k2", name: "other", state: "starting" })],
    problems: {
      "/repo/a.go": { k: { errors: 2, warnings: 1 }, k2: { errors: 0, warnings: 3 } },
      "/repo/b.go": { k: { errors: 1, warnings: 0 } },
      "/repo/closed.go": { k: { errors: 9, warnings: 9 } },
    },
  });
  render(<LanguageStatus />);
  const counts = screen.getByLabelText("3 errors, 4 warnings");
  expect(counts).toHaveTextContent("⨯ 3⚠ 4");
  expect(counts).toHaveAttribute("title", "gopls on me@box: ready\nother on me@box: starting");
});

it("offers to install a missing server, or to start a failed one again", async () => {
  useLanguageServers.setState({ servers: [server({ state: "missing" }), server({ key: "f", name: "pls", state: "failed", error: "panic" })] });
  render(<LanguageStatus />);
  const missing = screen.getByText("gopls: not installed");
  expect(missing).toHaveAttribute("title", "gopls isn't installed on me@box. Click to install it.");
  await userEvent.click(missing);
  expect(retry).toHaveBeenCalledWith("k");
  const failed = screen.getByText("pls: failed");
  expect(failed).toHaveAttribute("title", "pls on me@box: failed (panic). Click to start it again.");
  await userEvent.click(failed);
  expect(retry).toHaveBeenCalledWith("f");
});

it("offers to switch where a ready server runs, when it can run in Docker", async () => {
  useLanguageServers.setState({ servers: [server({ docker: true }), server({ key: "d", name: "ts", docker: true, runtime: "docker" })] });
  render(<LanguageStatus />);
  const local = screen.getByText("gopls");
  expect(local).toHaveAttribute("title", "gopls on me@box: ready. Click to run it in Docker.");
  await userEvent.click(local);
  expect(retry).toHaveBeenCalledWith("k");
  const docker = screen.getByText("ts · Docker");
  expect(docker).toHaveAttribute("title", "ts in Docker on me@box: ready. Click to run it on me@box itself.");
  await userEvent.click(docker);
  expect(retry).toHaveBeenCalledWith("d");
});

it("offers to set up a server that can't start in Docker", () => {
  useLanguageServers.setState({ servers: [server({ state: "missing", runtime: "docker", docker: true })] });
  render(<LanguageStatus />);
  expect(screen.getByText("gopls: not installed")).toHaveAttribute("title", "gopls can't start in Docker on me@box. Click to set it up.");
});

it("describes each state", () => {
  expect(describeServer(server({ state: "stopped" }))).toBe("gopls on me@box: stopped");
  expect(describeServer(server({ state: "failed" }))).toBe("gopls on me@box: failed");
  expect(describeServer(server({ runtime: "docker" }))).toBe("gopls in Docker on me@box: ready");
});
