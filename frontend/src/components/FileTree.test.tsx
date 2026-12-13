import { act, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Clipboard } from "@wailsio/runtime";
import { FS, Git, type Entry } from "../api";
import { useGit } from "../git";
import { useApp } from "../store";
import { change, content, entry, gitStatus, openFileTab, remote } from "../test/fixtures";
import { emit } from "../test/wails-runtime";
import { Dialogs } from "./Chrome";
import { FileTree, TREE_REFRESH_MS } from "./FileTree";

vi.mock("../buffers");

let disk: Record<string, Entry[]>;

async function show() {
  const user = userEvent.setup();
  render(
    <>
      <FileTree refreshKey={0} />
      <Dialogs />
    </>,
  );
  await screen.findByTitle("/repo/src");
  return user;
}

const menu = async (user: Awaited<ReturnType<typeof show>>, path: string, item: string) => {
  await user.pointer({ keys: "[MouseRight]", target: screen.getByTitle(path) });
  await user.click(screen.getByRole("button", { name: item }));
};

/** The prompt focuses its input, and selects the text in it, a frame after it opens. */
const focusedInput = () => vi.waitFor(() => expect(screen.getByRole("textbox")).toHaveFocus());

beforeEach(() => {
  useApp.setState({ ...useApp.getInitialState(), conn: remote, root: "/repo" }, true);
  useGit.setState(useGit.getInitialState(), true);
  disk = { "/repo": [entry("/repo/src", true), entry("/repo/a.txt")], "/repo/src": [entry("/repo/src/b.txt")] };
  vi.mocked(FS.ListDir).mockImplementation((async (_id: string, dir: string) => disk[dir]) as unknown as typeof FS.ListDir);
});

it("loads a folder when it is expanded", async () => {
  const user = await show();
  expect(FS.ListDir).toHaveBeenCalledExactlyOnceWith("c1", "/repo");
  await user.click(screen.getByTitle("/repo/src"));
  expect(await screen.findByTitle("/repo/src/b.txt")).toBeInTheDocument();
  await user.click(screen.getByTitle("/repo/src"));
  expect(screen.queryByTitle("/repo/src/b.txt")).not.toBeInTheDocument();
});

it("reloads the open folders on refresh", async () => {
  const user = userEvent.setup();
  const { rerender } = render(<FileTree refreshKey={0} />);
  await user.click(await screen.findByTitle("/repo/src"));
  await screen.findByTitle("/repo/src/b.txt");
  disk["/repo/src"] = [entry("/repo/src/c.txt")];
  rerender(<FileTree refreshKey={1} />);
  expect(await screen.findByTitle("/repo/src/c.txt")).toBeInTheDocument();
  expect(screen.queryByTitle("/repo/src/b.txt")).not.toBeInTheDocument();
});

it("shows what kind of file each one is", async () => {
  disk["/repo"].push(entry("/repo/main.go"), entry("/repo/README.md"));
  await show();
  const kind = (path: string) => screen.getByTitle(path).querySelector("[data-icon]");
  expect(kind("/repo/main.go")).toHaveAttribute("data-icon", "fileCode");
  expect(kind("/repo/main.go")).toHaveClass("text-cyan-600");
  expect(kind("/repo/README.md")).toHaveAttribute("data-icon", "fileInfo");
  expect(kind("/repo/a.txt")).toHaveAttribute("data-icon", "fileText");
  // Folders keep theirs.
  expect(kind("/repo/src")).toBeNull();
});

it("dims what git ignores, with everything in an ignored folder", async () => {
  useGit.setState({ status: gitStatus({ ignored: ["src"] }) });
  const user = await show();
  await user.click(screen.getByTitle("/repo/src"));
  await screen.findByTitle("/repo/src/b.txt");
  expect(screen.getByText("src")).toHaveClass("opacity-50");
  expect(screen.getByText("b.txt")).toHaveClass("opacity-50");
  expect(screen.getByText("a.txt")).not.toHaveClass("opacity-50");

  act(() => useGit.setState({ status: gitStatus({ ignored: ["a.txt"] }) }));
  expect(screen.getByText("b.txt")).not.toHaveClass("opacity-50");
  expect(screen.getByText("a.txt")).toHaveClass("opacity-50");
});

it("dims everything when the open folder is inside an ignored one", async () => {
  useGit.setState({ status: gitStatus({ root: "/", ignored: ["repo"] }) });
  await show();
  expect(screen.getByText("a.txt")).toHaveClass("opacity-50");
});

it("creates a file in the folder that was right-clicked", async () => {
  const user = await show();
  await menu(user, "/repo/src", "New File…");
  await focusedInput();
  await user.keyboard("c.txt{Enter}");
  expect(FS.CreateFile).toHaveBeenCalledWith("c1", "/repo/src/c.txt");
});

it("renames a file together with its open tab", async () => {
  useApp.setState({ files: [openFileTab("/repo/a.txt")], active: "/repo/a.txt" });
  const user = await show();
  await menu(user, "/repo/a.txt", "Rename…");
  await focusedInput();
  // The name is selected without its extension, so typing replaces just that.
  await user.keyboard("z{Enter}");
  await vi.waitFor(() => expect(FS.Rename).toHaveBeenCalledWith("c1", "/repo/a.txt", "/repo/z.txt"));
  await vi.waitFor(() => expect(useApp.getState().active).toBe("/repo/z.txt"));
  // The new name may be ignored.
  await vi.waitFor(() => expect(Git.Status).toHaveBeenCalled());
});

it("deletes only after confirmation", async () => {
  const user = await show();
  await menu(user, "/repo/a.txt", "Delete");
  await user.click(await screen.findByRole("button", { name: "Cancel" }));
  expect(FS.Delete).not.toHaveBeenCalled();

  await menu(user, "/repo/a.txt", "Delete");
  expect(await screen.findByText(/Permanently delete “a.txt” on the remote host/)).toBeInTheDocument();
  disk["/repo"] = [entry("/repo/src", true)];
  await user.click(screen.getByRole("button", { name: "Delete" }));
  await vi.waitFor(() => expect(screen.queryByTitle("/repo/a.txt")).not.toBeInTheDocument());
  expect(FS.Delete).toHaveBeenCalledExactlyOnceWith("c1", "/repo/a.txt");
});

it("copies a path", async () => {
  const user = await show();
  await menu(user, "/repo/a.txt", "Copy Path");
  expect(Clipboard.SetText).toHaveBeenCalledWith("/repo/a.txt");
});

it("marks changed files with their git status, and the folders they are in", async () => {
  disk["/repo/src"] = [entry("/repo/src/b.txt"), entry("/repo/src/new.txt"), entry("/repo/src/same.txt")];
  disk["/repo"].push(entry("/repo/clean", true), entry("/repo/fight.txt"), entry("/repo/staged.txt"));
  useGit.setState({
    status: gitStatus({
      files: [
        change("src/b.txt", { worktree: "M" }),
        change("src/new.txt", { worktree: "?" }),
        change("fight.txt", { index: "U", worktree: "U", conflict: true }),
        change("staged.txt", { index: "A", worktree: "M" }),
        change("gone.txt", { worktree: "D" }),
      ],
    }),
  });
  const user = await show();
  await user.click(screen.getByTitle("/repo/src"));
  await screen.findByTitle("/repo/src/b.txt");

  const mark = (path: string) => screen.getByTitle(path).querySelector("[aria-label]");
  expect(mark("/repo/src/b.txt")).toHaveTextContent("M");
  expect(mark("/repo/src/b.txt")).toHaveAccessibleName("Modified");
  expect(screen.getByText("b.txt")).toHaveClass("text-amber-700");
  expect(mark("/repo/src/new.txt")).toHaveTextContent("U");
  expect(screen.getByText("new.txt")).toHaveClass("text-green-700");
  expect(mark("/repo/fight.txt")).toHaveAccessibleName("Conflict");
  // Staged as new, and edited since: still a new file.
  expect(mark("/repo/staged.txt")).toHaveTextContent("A");
  expect(mark("/repo/src/same.txt")).toBeNull();
  expect(mark("/repo/a.txt")).toBeNull();
  // The changes in the folder are shown in the colour of the one that matters most.
  expect(mark("/repo/src")).toHaveAccessibleName("Contains changes");
  expect(screen.getByText("src")).toHaveClass("text-amber-700");
  expect(mark("/repo/clean")).toBeNull();

  act(() => useGit.setState({ status: gitStatus({ files: [change("src/new.txt", { worktree: "?" })] }) }));
  expect(mark("/repo/src/b.txt")).toBeNull();
  expect(screen.getByText("src")).toHaveClass("text-green-700");

  act(() => useGit.setState({ status: gitStatus({ files: [change("src/new.txt", { worktree: "?" }), change("src/b.txt", { conflict: true })] }) }));
  expect(screen.getByText("src")).toHaveClass("text-danger");

  act(() => useGit.setState({ status: { ...gitStatus(), repo: false, files: null } }));
  expect(mark("/repo/src")).toBeNull();
});

describe("while the tree is visible", () => {
  beforeEach(() => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  const later = () => act(() => vi.advanceTimersByTimeAsync(TREE_REFRESH_MS));

  it("shows files that other programs add, and refreshes the git status then", async () => {
    const user = await show();
    await user.click(screen.getByTitle("/repo/src"));
    await screen.findByTitle("/repo/src/b.txt");
    vi.mocked(FS.ListDir).mockClear();

    // Nothing changed: the git status is left alone.
    await later();
    expect(FS.ListDir).toHaveBeenCalledWith("c1", "/repo");
    expect(FS.ListDir).toHaveBeenCalledWith("c1", "/repo/src");
    expect(Git.Status).not.toHaveBeenCalled();

    disk["/repo/src"] = [entry("/repo/src/b.txt"), entry("/repo/src/c.txt")];
    await later();
    expect(screen.getByTitle("/repo/src/c.txt")).toBeInTheDocument();
    expect(Git.Status).toHaveBeenCalledOnce();
  });

  it("keeps quiet about folders it can no longer list", async () => {
    await show();
    vi.mocked(FS.ListDir).mockRejectedValue(new Error("gone"));
    await later();
    expect(FS.ListDir).toHaveBeenCalled();
    expect(useApp.getState().toast).toBeNull();
    expect(screen.getByTitle("/repo/a.txt")).toBeInTheDocument();
  });

  it("stops while another view is shown, and catches up when it's back", async () => {
    await show();
    act(() => useApp.setState({ sidebarView: "git" }));
    disk["/repo"] = [entry("/repo/src", true), entry("/repo/z.txt")];
    vi.mocked(FS.ListDir).mockClear();
    await later();
    expect(FS.ListDir).not.toHaveBeenCalled();

    act(() => useApp.setState({ sidebarView: "files" }));
    expect(await screen.findByTitle("/repo/z.txt")).toBeInTheDocument();
  });

  it("reloads when the window gets the focus back", async () => {
    await show();
    disk["/repo"] = [entry("/repo/src", true), entry("/repo/z.txt")];
    act(() => void window.dispatchEvent(new Event("focus")));
    expect(await screen.findByTitle("/repo/z.txt")).toBeInTheDocument();
  });
});

describe("files dropped from Finder", () => {
  const local = { id: "local", label: "This Mac", host: "", user: "", port: 0, home: "" };
  const drop = (files: string[], dir: string) => act(() => emit("files:dropped", { files, dir }));
  const toast = () => useApp.getState().toast;

  it("can land on any folder: the one clicked, the one a file is in, or the open one below the rows", async () => {
    const user = await show();
    await user.click(screen.getByTitle("/repo/src"));
    await screen.findByTitle("/repo/src/b.txt");
    expect(screen.getByTitle("/repo/src")).toHaveAttribute("data-file-drop-target", "/repo/src");
    expect(screen.getByTitle("/repo/src/b.txt")).toHaveAttribute("data-file-drop-target", "/repo/src");
    expect(screen.getByTitle("/repo/a.txt")).toHaveAttribute("data-file-drop-target", "/repo");
    expect(screen.getByTitle("/repo/a.txt").parentElement).toHaveAttribute("data-file-drop-target", "/repo");
  });

  it("copies them into the folder, and shows it open", async () => {
    useApp.setState({ conn: local });
    vi.mocked(FS.Import).mockImplementation((async () => {
      disk["/repo/src"] = [...disk["/repo/src"], entry("/repo/src/x.png")];
      return 2;
    }) as unknown as typeof FS.Import);
    await show();
    await drop(["/Users/me/x.png", "/Users/me/y"], "/repo/src");
    await vi.waitFor(() => expect(FS.Import).toHaveBeenCalled());
    expect(FS.Import).toHaveBeenCalledWith("local", ["/Users/me/x.png", "/Users/me/y"], "/repo/src", false);
    expect(await screen.findByTitle("/repo/src/x.png")).toBeInTheDocument();
    expect(toast()).toMatchObject({ text: "Copied 2 items to src", error: false });
    expect(Git.Status).toHaveBeenCalled();
  });

  it("uploads them to a remote host", async () => {
    vi.mocked(FS.Import).mockImplementation((async () => {
      expect(toast()?.text).toBe("Uploading 1 item to repo…");
      return 1;
    }) as unknown as typeof FS.Import);
    await show();
    await drop(["/Users/me/x.png"], "/repo");
    await vi.waitFor(() => expect(toast()?.text).toBe("Uploaded 1 item to repo"));
    expect(FS.Import).toHaveBeenCalledWith("c1", ["/Users/me/x.png"], "/repo", false);
  });

  it("asks before replacing what is there", async () => {
    vi.mocked(FS.Import).mockResolvedValue(1);
    vi.mocked(FS.ReadFile).mockResolvedValue(content("", { mtime: 2 }));
    useApp.setState({ files: [openFileTab("/repo/a.txt")] });
    const user = await show();

    await drop(["/Users/me/a.txt", "/Users/me/new.txt"], "/repo");
    expect(await screen.findByText("Replace “a.txt”?")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Cancel" }));
    expect(FS.Import).not.toHaveBeenCalled();

    await drop(["/Users/me/a.txt", "/Users/me/src"], "/repo");
    expect(await screen.findByText("Replace 2 items?")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Skip" }));
    await vi.waitFor(() => expect(FS.Import).toHaveBeenLastCalledWith("c1", ["/Users/me/a.txt", "/Users/me/src"], "/repo", false));

    await drop(["/Users/me/a.txt"], "/repo");
    await user.click(await screen.findByRole("button", { name: "Replace" }));
    await vi.waitFor(() => expect(FS.Import).toHaveBeenLastCalledWith("c1", ["/Users/me/a.txt"], "/repo", true));
    // The open file is read again.
    await vi.waitFor(() => expect(FS.ReadFile).toHaveBeenCalledWith("c1", "/repo/a.txt"));
  });

  it("doesn't ask about a file dropped on the folder it is in", async () => {
    useApp.setState({ conn: local });
    await show();
    await drop(["/repo/a.txt"], "/repo");
    await vi.waitFor(() => expect(toast()?.text).toBe("Nothing was copied"));
    expect(useApp.getState().dialog).toBeNull();
  });

  it("ignores drops outside the open folder, and without a connection", async () => {
    await show();
    await drop(["/Users/me/x"], "/elsewhere");
    await drop([], "/repo");
    act(() => useApp.setState({ conn: null }));
    await drop(["/Users/me/x"], "/repo");
    await new Promise((r) => setTimeout(r, 10));
    expect(FS.Import).not.toHaveBeenCalled();
  });

  it("says why it failed, and shows what was copied", async () => {
    vi.mocked(FS.Import).mockRejectedValue(new Error("disk full"));
    await show();
    vi.mocked(FS.ListDir).mockClear();
    await drop(["/Users/me/x"], "/repo/src");
    await vi.waitFor(() => expect(toast()).toMatchObject({ text: "Could not copy to src: disk full", error: true }));
    expect(FS.ListDir).toHaveBeenCalledWith("c1", "/repo/src");
  });
});
