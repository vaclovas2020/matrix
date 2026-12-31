import { act, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { Term } from "../api";
import { contribute } from "../plugins/registry";
import { confirmDialog, promptText, promptWithOption, toast, useApp } from "../store";
import { openFileTab, remote, target, termTab } from "../test/fixtures";
import * as terminals from "../terminals";
import { withClaudeCode } from "../test/plugins";
import { Dialogs, StatusBar, TitleBar, Toast } from "./Chrome";

vi.mock("../buffers");
vi.mock("../terminals");

beforeEach(() => useApp.setState(useApp.getInitialState(), true));

describe("Dialogs", () => {
  const ask = async <T,>(open: () => Promise<T>) => {
    render(<Dialogs />);
    let answer!: Promise<T>;
    await act(async () => void (answer = open()));
    return { answer, user: userEvent.setup() };
  };

  it("returns the typed text", async () => {
    const { answer, user } = await ask(() => promptText("Name"));
    // It gets focus a frame after the dialog opens.
    await vi.waitFor(() => expect(screen.getByRole("textbox")).toHaveFocus());
    await user.keyboard("hello{Enter}");
    expect(await answer).toBe("hello");
    expect(screen.queryByText("Name")).not.toBeInTheDocument();
  });

  it("starts each prompt with its own text", async () => {
    const { answer, user } = await ask(() => promptText("Rename", "a.txt"));
    expect(screen.getByRole("textbox")).toHaveValue("a.txt");
    await user.keyboard("{Escape}");
    expect(await answer).toBeNull();
    await act(async () => void promptText("Rename", "b.txt"));
    expect(screen.getByRole("textbox")).toHaveValue("b.txt");
  });

  it("hides what is typed into a password prompt", async () => {
    await ask(() => promptText("Password", "", { secret: true }));
    expect(document.querySelector("input")).toHaveAttribute("type", "password");
  });

  it("shows a checkbox only when asked, and returns whether it was ticked", async () => {
    const { answer, user } = await ask(() => promptWithOption("Passphrase", { label: "Remember it", checked: true }, { secret: true }));
    const box = screen.getByRole("checkbox", { name: "Remember it" });
    expect(box).toBeChecked();
    await vi.waitFor(() => expect(document.querySelector("input[type=password]")).toHaveFocus());
    await user.keyboard("phrase{Enter}");
    expect(await answer).toEqual({ value: "phrase", checked: true });

    let unticked!: Promise<{ value: string; checked: boolean } | null>;
    await act(async () => void (unticked = promptWithOption("Passphrase", { label: "Remember it", checked: true })));
    await user.click(screen.getByRole("checkbox", { name: "Remember it" }));
    await user.click(screen.getByRole("button", { name: "OK" }));
    expect(await unticked).toEqual({ value: "", checked: false });

    let cancelled!: Promise<{ value: string; checked: boolean } | null>;
    await act(async () => void (cancelled = promptWithOption("Passphrase", { label: "Remember it", checked: false })));
    expect(screen.getByRole("checkbox", { name: "Remember it" })).not.toBeChecked();
    await user.keyboard("{Escape}");
    expect(await cancelled).toBeNull();

    await act(async () => void promptText("Name"));
    expect(screen.queryByRole("checkbox")).not.toBeInTheDocument();
  });

  it("shows a dialog that waited for another, with its own button focused", async () => {
    const buttons = [{ id: "later", label: "Not now" }, { id: "install", label: "Install", primary: true }];
    const { answer, user } = await ask(() => confirmDialog("ty isn't installed", "Install it?", buttons));
    let second!: Promise<string | null>;
    await act(async () => void (second = confirmDialog("Ruff isn't installed", "Install it?", buttons)));
    expect(screen.queryByText("Ruff isn't installed")).not.toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Not now" }));
    expect(await answer).toBe("later");
    expect(screen.queryByText("ty isn't installed")).not.toBeInTheDocument();
    expect(screen.getByText("Ruff isn't installed")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Install" })).toHaveFocus();
    await user.keyboard("{Enter}");
    expect(await second).toBe("install");
  });

  it("returns the clicked button, and null on Escape", async () => {
    const buttons = [{ id: "yes", label: "Yes", primary: true }];
    const { answer, user } = await ask(() => confirmDialog("Sure?", "Really", buttons, "details"));
    expect(screen.getByText("details")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Yes" }));
    expect(await answer).toBe("yes");

    let second!: Promise<string | null>;
    await act(async () => void (second = confirmDialog("Sure?", "Really", buttons)));
    await user.keyboard("{Escape}");
    expect(await second).toBeNull();
  });
});

describe("TitleBar", () => {
  it("shows the file or terminal and where it is", () => {
    useApp.setState({ conn: remote, target, root: "/repo", files: [openFileTab("/repo/a.txt")], active: "/repo/a.txt" });
    render(<TitleBar />);
    expect(screen.getByText("a.txt — me@box:/repo — Matrix")).toBeInTheDocument();
    act(() => useApp.setState({ terms: [termTab("t1", { title: "claude", place: "editor" })], active: "term:t1" }));
    expect(screen.getByText("claude — me@box:/repo — Matrix")).toBeInTheDocument();
  });
});

describe("StatusBar", () => {
  it("turns auto-save on and off", async () => {
    render(<StatusBar />);
    await userEvent.click(screen.getByRole("button", { name: "Auto Save: Off" }));
    expect(useApp.getState().autoSave).toBe(true);
    expect(localStorage.getItem("matrix.autoSave")).toBe("1");
    await userEvent.click(screen.getByRole("button", { name: "Auto Save: On" }));
    expect(useApp.getState().autoSave).toBe(false);
    expect(localStorage.getItem("matrix.autoSave")).toBe("0");
  });

  it("shows the state of the connection", () => {
    render(<StatusBar />);
    expect(screen.getByText("Not connected")).toBeInTheDocument();
    act(() => useApp.setState({ root: "/repo" }));
    expect(screen.getByText("Disconnected")).toBeInTheDocument();
  });

  it("offers a restart only once an update is ready", () => {
    render(<StatusBar />);
    expect(screen.queryByText("Restart to update")).not.toBeInTheDocument();
    act(() => useApp.setState({ update: { version: "1.0.0", enabled: true, ready: "1.1.0", busy: false } }));
    expect(screen.getByText("Restart to update")).toBeInTheDocument();
  });

  it("opens Claude Code in the main area", async () => {
    const off = withClaudeCode();
    vi.mocked(terminals.create).mockReturnValue({ cols: 80, rows: 24 });
    useApp.setState({ conn: remote, target, root: "/repo" });
    render(<StatusBar />);
    expect(screen.getByRole("button", { name: "Claude Code" })).toHaveAttribute("title", "Run Claude Code on the remote host");
    await userEvent.click(screen.getByRole("button", { name: "Claude Code" }));
    expect(Term.Open).toHaveBeenCalledWith(expect.objectContaining({ kind: "remote", cwd: "/repo", command: "claude" }));
    const { terms, active, activeTerm, terminalOpen } = useApp.getState();
    expect(terms).toMatchObject([{ title: "claude", place: "editor" }]);
    // The terminal panel stays closed.
    expect({ active, activeTerm, terminalOpen }).toEqual({ active: `term:${terms[0].id}`, activeTerm: null, terminalOpen: false });
    act(off);
    expect(screen.queryByRole("button", { name: "Claude Code" })).not.toBeInTheDocument();
  });
});

it("shows what a plugin's item renders in place of its label", async () => {
  const run = vi.fn<() => void>();
  const off = contribute("statusItems", "p", { id: "jobs", label: "Jobs", icon: "server", render: () => <b>3 jobs</b>, run });
  const offPlain = contribute("statusItems", "p", { id: "plain", label: "Plain", icon: "server", run });
  const offBare = contribute("statusItems", "p", { id: "bare", label: "Bare", run });
  render(<StatusBar />);
  await userEvent.click(screen.getByRole("button", { name: "3 jobs" }));
  expect(run).toHaveBeenCalledOnce();
  expect(screen.queryByText("Jobs")).not.toBeInTheDocument();
  // Only a label with an icon to stand for it makes way in a narrow window.
  expect(screen.getByText("Plain")).toHaveClass("max-[1000px]:sr-only");
  expect(screen.getByText("Bare")).not.toHaveClass("max-[1000px]:sr-only");
  act(() => [off, offPlain, offBare].forEach((f) => f()));
});

it("a toast goes away when clicked", async () => {
  render(<Toast />);
  act(() => toast("Saved"));
  await userEvent.click(screen.getByText("Saved"));
  expect(screen.queryByText("Saved")).not.toBeInTheDocument();
});
