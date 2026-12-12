import { act, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { FS, SSH, type ConnectResult } from "../api";
import { clearRecent, loadRecent, useApp, type Recent } from "../store";
import { remote, target } from "../test/fixtures";
import { ConnectionPanel, FolderPicker } from "./ConnectionPanel";

vi.mock("../buffers");
vi.mock("../terminals");

const connected: ConnectResult = { connection: remote, needPassword: false, needPassphrase: "", error: "" };
const remember = (...list: Recent[]) => localStorage.setItem("matrix.recent", JSON.stringify(list));
const recentRemote: Recent = { ...target, label: "me@box", root: "/srv/app" };
const recentLocal: Recent = { host: "", user: "", port: 0, label: "This Mac", root: "/Users/me/notes", local: true };

beforeEach(() => {
  useApp.setState(useApp.getInitialState(), true);
  vi.mocked(SSH.Connect).mockResolvedValue(connected);
  vi.mocked(FS.ResolveDir).mockImplementation((async (_id: string, dir: string) => dir) as unknown as typeof FS.ResolveDir);
});

describe("ConnectionPanel", () => {
  it("lists hosts from the SSH config and connects by alias", async () => {
    vi.mocked(SSH.ListHosts).mockResolvedValue([
      { alias: "web", hostName: "web.example", user: "me", port: 22 },
      { alias: "db", hostName: "10.0.0.2", user: "root", port: 2222 },
    ]);
    render(<ConnectionPanel />);
    expect(await screen.findByText("me@web.example")).toBeInTheDocument();
    expect(screen.getByText("root@10.0.0.2:2222")).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: /^db/ }));
    // The user and port come from the config, so they are left to Go.
    expect(SSH.Connect).toHaveBeenCalledWith(expect.objectContaining({ host: "db", user: "", port: 0 }));
  });

  it("says so when there are no hosts", async () => {
    vi.mocked(SSH.ListHosts).mockRejectedValue(new Error("unreadable"));
    render(<ConnectionPanel />);
    expect(await screen.findByText("No hosts in ~/.ssh/config.")).toBeInTheDocument();
  });

  it("connects to a typed address", async () => {
    const user = userEvent.setup();
    render(<ConnectionPanel />);
    expect(screen.getByRole("button", { name: "Connect" })).toBeDisabled();
    await user.type(screen.getByPlaceholderText("host or user@host:port"), " box ");
    await user.type(screen.getByPlaceholderText("user (optional)"), "me");
    await user.type(screen.getByPlaceholderText("22"), "22x22");
    await user.click(screen.getByRole("button", { name: "Connect" }));
    expect(SSH.Connect).toHaveBeenCalledWith(expect.objectContaining({ host: "box", user: "me", port: 2222 }));
  });

  it("shows the workspace being reopened at launch as busy", () => {
    remember(recentRemote, recentLocal);
    useApp.setState({ restoring: "recent:me@box:/srv/app" });
    render(<ConnectionPanel />);
    const button = screen.getByRole("button", { name: /^app/ });
    expect(button).toHaveTextContent("Connecting…");
    expect(button).toBeDisabled();
    expect(screen.getByRole("button", { name: /^notes/ })).toBeDisabled();
  });

  it("allows one connection attempt at a time", async () => {
    remember(recentRemote);
    vi.mocked(SSH.Connect).mockReturnValue(new Promise(() => {}) as ReturnType<typeof SSH.Connect>);
    render(<ConnectionPanel />);
    const button = screen.getByRole("button", { name: /^app/ });
    await userEvent.click(button);
    expect(button).toHaveTextContent("Connecting…");
    expect(button).toBeDisabled();
    expect(screen.getByRole("button", { name: /Open File or Folder/ })).toBeDisabled();
  });

  it("reopens a recent remote folder", async () => {
    remember(recentRemote);
    render(<ConnectionPanel />);
    await userEvent.click(screen.getByRole("button", { name: /^app/ }));
    await vi.waitFor(() => expect(useApp.getState()).toMatchObject({ conn: remote, root: "/srv/app" }));
    expect(SSH.Connect).toHaveBeenCalledWith(expect.objectContaining(target));
  });

  it("reopens a recent local folder without connecting", async () => {
    remember(recentLocal);
    render(<ConnectionPanel />);
    await userEvent.click(screen.getByRole("button", { name: /^notes/ }));
    await vi.waitFor(() => expect(useApp.getState().root).toBe("/Users/me/notes"));
    expect(useApp.getState().conn?.id).toBe("local");
    expect(SSH.Connect).not.toHaveBeenCalled();
  });

  it("reports a recent folder that is gone", async () => {
    remember(recentLocal);
    vi.mocked(FS.ResolveDir).mockRejectedValue(new Error("no such folder"));
    render(<ConnectionPanel />);
    await userEvent.click(screen.getByRole("button", { name: /^notes/ }));
    await vi.waitFor(() => expect(useApp.getState().toast?.text).toBe("/Users/me/notes: no such folder"));
    expect(useApp.getState().root).toBeNull();
  });

  it("forgets a recent folder", async () => {
    remember(recentRemote, recentLocal);
    render(<ConnectionPanel />);
    const row = screen.getByRole("button", { name: /^app/ }).closest("li")!;
    await userEvent.click(within(row).getByRole("button", { name: "Remove from recent" }));
    expect(screen.queryByRole("button", { name: /^app/ })).not.toBeInTheDocument();
    expect(loadRecent()).toEqual([recentLocal]);
  });

  it("follows the list when it changes elsewhere, e.g. from the menu", () => {
    remember(recentRemote);
    render(<ConnectionPanel />);
    expect(screen.getByRole("button", { name: /^app/ })).toBeInTheDocument();
    act(() => clearRecent());
    expect(screen.queryByText("Recent")).not.toBeInTheDocument();
  });
});

describe("FolderPicker", () => {
  beforeEach(() => useApp.setState({ conn: remote, target }));

  it("starts in the home folder and opens what is typed", async () => {
    const user = userEvent.setup();
    render(<FolderPicker />);
    const input = screen.getByRole("textbox");
    expect(input).toHaveValue("/home/me");
    await user.type(input, "/code{Enter}");
    expect(FS.ResolveDir).toHaveBeenCalledWith("c1", "/home/me/code");
    await vi.waitFor(() => expect(useApp.getState().root).toBe("/home/me/code"));
  });

  it("suggests only recent folders of this host", async () => {
    remember({ ...recentRemote, label: "other" }, { ...recentRemote, root: "/srv/web" });
    render(<FolderPicker />);
    expect(screen.getByRole("textbox")).toHaveValue("/srv/web");
    expect(screen.getAllByRole("listitem").map((li) => li.textContent)).toEqual(["/srv/web"]);
  });

  it("stays open when the folder can't be opened", async () => {
    vi.mocked(FS.ResolveDir).mockRejectedValue(new Error("not a directory"));
    render(<FolderPicker />);
    await userEvent.click(screen.getByRole("button", { name: "Open Folder" }));
    expect(useApp.getState()).toMatchObject({ root: null, toast: { text: "not a directory", error: true } });
    expect(screen.getByRole("button", { name: "Open Folder" })).toBeEnabled();
  });
});
