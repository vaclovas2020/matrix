import { act, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { MCP, McpAgentState, type McpAgentStatus, type McpStatus } from "../api";
import { usePlugins } from "../plugins/host";
import { useApp } from "../store";
import { remote, target } from "../test/fixtures";
import { McpView } from "./McpView";

vi.mock("../terminals");

const status = (over: Partial<McpStatus> = {}): McpStatus => ({
  platform: "macOS arm64",
  supported: true,
  path: "/home/me/.local/bin/matrix-cli",
  installed: true,
  version: "1.2.0",
  error: "",
  available: "1.2.0",
  update: false,
  tools: [
    { name: "read_file", title: "Read a file", description: "Reads a text file", readOnly: true, destructive: false },
    { name: "create_file", title: "Create a file", description: "Creates a text file", readOnly: false, destructive: false },
    { name: "delete_path", title: "Delete", description: "Deletes for good", readOnly: false, destructive: true },
  ],
  agents: [
    { id: "claude-code", name: "Claude Code", found: true },
    { id: "codex", name: "Codex", found: true },
    { id: "devin", name: "Devin", found: false },
  ],
  ...over,
});

const is = (state: McpAgentState, source = ""): McpAgentStatus => ({ state, source });

/** Answers for each agent, by its id, as its settings are now. */
const agentsAre = (now: Record<string, McpAgentStatus>) =>
  vi.mocked(MCP.AgentStatus).mockImplementation((async (_conn: string, id: string) => now[id]) as unknown as typeof MCP.AgentStatus);

/** Lists the built-in plugins of agents, by id, as enabled or disabled. */
const pluginsAre = (enabled: Record<string, boolean>) =>
  usePlugins.setState({
    list: Object.entries(enabled).map(([id, on]) => ({
      id,
      name: id,
      version: "",
      description: "",
      author: "Matrix",
      main: "",
      minMatrixVersion: "",
      builtin: true,
      enabled: on,
      error: "",
    })),
  });

const missing = status({ installed: false, version: "", tools: [] });
const button = (name: string) => screen.findByRole("button", { name });
const row = (name: string) => screen.getByText(name, { selector: "span" }).closest("li")!;
const toastText = () => useApp.getState().toast?.text;

beforeEach(() => {
  useApp.setState(useApp.getInitialState(), true);
  usePlugins.setState(usePlugins.getInitialState(), true);
  vi.mocked(MCP.Status).mockResolvedValue(status());
  vi.mocked(MCP.AgentStatus).mockResolvedValue(is(McpAgentState.AgentAbsent));
});

it("lists the tools, saying which only read and which can lose something", async () => {
  render(<McpView />);
  const tools = await screen.findByRole("region", { name: "Tools" });
  expect(within(tools).getAllByRole("listitem").map((li) => li.textContent)).toEqual([
    "read_fileRead-onlyReads a text file",
    "create_fileCreates a text file",
    "delete_pathCan replace or deleteDeletes for good",
  ]);
});

describe("the machine", () => {
  it("is this Mac when nothing is open", async () => {
    render(<McpView />);
    expect(screen.getByText("This Mac")).toBeInTheDocument();
    expect(await screen.findByText("macOS arm64")).toBeInTheDocument();
    expect(MCP.Status).toHaveBeenCalledExactlyOnceWith("local");
  });

  it("follows the workspace to a host, and says when that is disconnected", async () => {
    render(<McpView />);
    await screen.findByText("read_file");
    vi.mocked(MCP.Status).mockResolvedValue(status({ platform: "Linux x86_64" }));
    act(() => useApp.setState({ conn: remote, target, root: "/repo" }));
    expect(await screen.findByText("Linux x86_64")).toBeInTheDocument();
    expect(screen.getByText("me@box")).toBeInTheDocument();
    expect(MCP.Status).toHaveBeenLastCalledWith("c1");
    act(() => useApp.setState({ conn: null }));
    expect(screen.getByText(/^Disconnected from box/)).toBeInTheDocument();
    expect(screen.queryByText("read_file")).not.toBeInTheDocument();
  });

  it("can be looked at again after that failed", async () => {
    vi.mocked(MCP.Status).mockRejectedValueOnce(new Error("sh took too long and was stopped"));
    render(<McpView />);
    expect(await screen.findByText("sh took too long and was stopped")).toBeInTheDocument();
    await userEvent.click(await button("Refresh"));
    expect(await screen.findByText("read_file")).toBeInTheDocument();
    expect(screen.queryByText("sh took too long and was stopped")).not.toBeInTheDocument();
  });
});

describe("matrix-cli", () => {
  it("is installed with a click, and its tools appear", async () => {
    vi.mocked(MCP.Status).mockResolvedValue(missing);
    vi.mocked(MCP.Install).mockResolvedValue(status());
    render(<McpView />);
    expect(await screen.findByText("Not installed. It goes in /home/me/.local/bin/matrix-cli")).toBeInTheDocument();
    expect(screen.getByText("The tools are listed once matrix-cli is installed.")).toBeInTheDocument();
    // Agents could not run it yet.
    expect(await button("Add to Codex")).toBeDisabled();
    expect(MCP.Install).not.toHaveBeenCalled();
    await userEvent.click(await button("Install"));
    expect(MCP.Install).toHaveBeenCalledExactlyOnceWith("local");
    expect(await screen.findByText("read_file")).toBeInTheDocument();
    expect(toastText()).toBe("Installed matrix-cli 1.2.0.");
    expect(await button("Add to Codex")).toBeEnabled();
    expect(await button("Reinstall")).toBeInTheDocument();
  });

  it("is updated when Matrix has a newer one", async () => {
    vi.mocked(MCP.Status).mockResolvedValue(status({ version: "1.1.0", update: true }));
    vi.mocked(MCP.Install).mockResolvedValue(status());
    render(<McpView />);
    await userEvent.click(await button("Update to 1.2.0"));
    expect(await screen.findByText("1.2.0")).toBeInTheDocument();
    expect(toastText()).toBe("Updated to matrix-cli 1.2.0.");
  });

  it("says why it can't be installed, and looks again", async () => {
    vi.mocked(MCP.Status).mockResolvedValue(missing);
    vi.mocked(MCP.Install).mockRejectedValue(new Error("disk full"));
    render(<McpView />);
    await userEvent.click(await button("Install"));
    expect(toastText()).toBe("Cannot install matrix-cli: disk full");
    expect(MCP.Status).toHaveBeenCalledTimes(2);
    expect(await button("Install")).toBeEnabled();
  });

  it("can be installed again when it doesn't run", async () => {
    vi.mocked(MCP.Status).mockResolvedValue(status({ version: "", update: true, error: "exec format error", tools: [] }));
    render(<McpView />);
    expect(await screen.findByText(/exec format error/)).toBeInTheDocument();
    expect(await button("Reinstall")).toBeInTheDocument();
  });

  it.each([
    ["the system isn't supported", status({ ...missing, supported: false, platform: "FreeBSD amd64" }), /There is no matrix-cli for this system/],
    ["the build has none", status({ ...missing, available: "" }), /comes without matrix-cli/],
  ])("has no button when %s", async (_name, st, text) => {
    vi.mocked(MCP.Status).mockResolvedValue(st);
    render(<McpView />);
    expect(await screen.findByText(text)).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Install" })).not.toBeInTheDocument();
  });
});

describe("agents", () => {
  it("are asked where they are installed, and added or removed with a click", async () => {
    const now = { "claude-code": is(McpAgentState.AgentAbsent), codex: is(McpAgentState.AgentAbsent) };
    agentsAre(now);
    vi.mocked(MCP.SetAgent).mockImplementation((async (_conn: string, _id: string, on: boolean) => {
      now["claude-code"] = is(on ? McpAgentState.AgentAdded : McpAgentState.AgentAbsent);
    }) as unknown as typeof MCP.SetAgent);
    render(<McpView />);
    await userEvent.click(await button("Add to Claude Code"));
    expect(MCP.SetAgent).toHaveBeenLastCalledWith("local", "claude-code", true);
    expect(toastText()).toBe("Added to Claude Code. Sessions that are running need a restart.");
    await userEvent.click(await button("Remove from Claude Code"));
    expect(MCP.SetAgent).toHaveBeenLastCalledWith("local", "claude-code", false);
    expect(await button("Add to Claude Code")).toBeEnabled();
    expect(row("Claude Code")).toHaveTextContent("Doesn’t use matrix-cli yet");

    expect(row("Devin")).toHaveTextContent("Not installed here");
    expect(within(row("Devin")).queryByRole("button")).not.toBeInTheDocument();
    expect(MCP.AgentStatus).not.toHaveBeenCalledWith("local", "devin");
  });

  it("that read another's settings say so, and follow when those change", async () => {
    vi.mocked(MCP.Status).mockResolvedValue(
      status({
        agents: [
          { id: "claude-code", name: "Claude Code", found: true },
          { id: "devin", name: "Devin", found: true },
        ],
      }),
    );
    const now = { "claude-code": is(McpAgentState.AgentAdded), devin: is(McpAgentState.AgentShared, "~/.claude.json") };
    agentsAre(now);
    vi.mocked(MCP.SetAgent).mockImplementation((async () => {
      now["claude-code"] = now.devin = is(McpAgentState.AgentAbsent);
    }) as unknown as typeof MCP.SetAgent);
    render(<McpView />);
    expect(await screen.findByText("Uses matrix-cli from ~/.claude.json, which Devin reads too. Remove it there")).toBeInTheDocument();
    expect(within(row("Devin")).queryByRole("button")).not.toBeInTheDocument();
    await userEvent.click(await button("Remove from Claude Code"));
    expect(await button("Add to Devin")).toBeEnabled();
  });

  it("stay as they are when that fails", async () => {
    vi.mocked(MCP.SetAgent).mockRejectedValue(new Error("not logged in"));
    render(<McpView />);
    await userEvent.click(await button("Add to Codex"));
    expect(toastText()).toBe("Cannot add matrix-cli to Codex: not logged in");
    expect(await button("Add to Codex")).toBeEnabled();
  });

  it("that can't be asked, or have another server of that name, can't be changed", async () => {
    vi.mocked(MCP.AgentStatus).mockImplementation((async (_conn: string, id: string) => {
      if (id === "codex") throw new Error("bad config");
      return is(McpAgentState.AgentOther);
    }) as unknown as typeof MCP.AgentStatus);
    render(<McpView />);
    expect(await screen.findByText("bad config")).toBeInTheDocument();
    expect(await screen.findByText(/another MCP server named matrix/)).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /^(Add|Remove)/ })).not.toBeInTheDocument();
  });

  it("are neither listed nor asked while their plugins are disabled", async () => {
    pluginsAre({ "claude-code": true, codex: false, devin: true });
    render(<McpView />);
    expect(await button("Add to Claude Code")).toBeInTheDocument();
    expect(row("Devin")).toBeInTheDocument();
    expect(screen.queryByText("Codex")).not.toBeInTheDocument();
    expect(MCP.AgentStatus).not.toHaveBeenCalledWith("local", "codex");

    act(() => pluginsAre({ "claude-code": false, codex: true, devin: true }));
    expect(await button("Add to Codex")).toBeInTheDocument();
    expect(screen.queryByText("Claude Code")).not.toBeInTheDocument();
  });

  it("are missed when all their plugins are disabled", async () => {
    pluginsAre({ "claude-code": false, codex: false, devin: false });
    render(<McpView />);
    const agents = await screen.findByRole("region", { name: "Agents" });
    expect(agents).toHaveTextContent("No agents are enabled. Enable their plugins on the Plugins page.");
    expect(within(agents).queryByRole("listitem")).not.toBeInTheDocument();
    expect(MCP.AgentStatus).not.toHaveBeenCalled();
  });

  it("are asked again on Refresh", async () => {
    render(<McpView />);
    await button("Add to Codex");
    vi.mocked(MCP.AgentStatus).mockResolvedValue(is(McpAgentState.AgentAdded));
    await userEvent.click(await button("Refresh"));
    expect(await button("Remove from Codex")).toBeInTheDocument();
  });
});
