import { act, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, expect, it, vi } from "vitest";
import { Clipboard } from "@wailsio/runtime";
import { FS, Git, type Entry } from "../api";
import { useGit } from "../git";
import { useApp } from "../store";
import { entry, gitStatus, openFileTab, remote } from "../test/fixtures";
import { Dialogs } from "./Chrome";
import { FileTree } from "./FileTree";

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
