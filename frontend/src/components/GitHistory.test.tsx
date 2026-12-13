import { act, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { FS, Git } from "../api";
import { useApp } from "../store";
import { commitEntry, content, gitStatus, remote } from "../test/fixtures";
import { GitHistory, HISTORY_PAGE, timeAgo } from "./GitHistory";

vi.mock("../buffers");

beforeEach(() => {
  useApp.setState({ ...useApp.getInitialState(), conn: remote, root: "/repo" }, true);
  vi.mocked(Git.Log).mockResolvedValue([
    commitEntry("Add login", { refs: ["HEAD -> main", "origin/main", "tag: v2"], body: "Details\nhere" }),
    commitEntry("Initial commit"),
  ]);
});

const toggle = () => screen.getByRole("button", { name: "History" });
const rows = () => screen.queryAllByRole("listitem").map((li) => li.textContent);

describe("GitHistory", () => {
  it("is closed at first, and stays as it was left", async () => {
    const user = userEvent.setup();
    const { unmount } = render(<GitHistory status={gitStatus()} />);
    expect(toggle()).toHaveAttribute("aria-expanded", "false");
    expect(Git.Log).not.toHaveBeenCalled();

    await user.click(toggle());
    await screen.findByText("Initial commit");
    expect(Git.Log).toHaveBeenCalledWith("c1", "/repo", HISTORY_PAGE + 1);
    unmount();

    render(<GitHistory status={gitStatus()} />);
    expect(toggle()).toHaveAttribute("aria-expanded", "true");
    await screen.findByText("Initial commit");
    await user.click(toggle());
    expect(screen.queryByRole("list")).not.toBeInTheDocument();
  });

  it("lists commits with their branches and tags, and shows the details of one clicked", async () => {
    localStorage.setItem("matrix.gitHistoryOpen", "1");
    const user = userEvent.setup();
    render(<GitHistory status={gitStatus()} />);
    await screen.findByText("Initial commit");
    expect(rows()).toEqual(["Add loginmainorigin/mainv21 hr. ago", "Initial commit1 hr. ago"]);

    const row = screen.getByRole("button", { name: /Add login/ });
    await user.click(row);
    expect(row).toHaveAttribute("aria-expanded", "true");
    expect(screen.getByText(/Details/)).toHaveTextContent("Details here");
    expect(screen.getByText("Add login".padEnd(40, "0"))).toBeInTheDocument();
    await user.click(row);
    expect(screen.queryByText(/Details/)).not.toBeInTheDocument();
  });

  it("lists the files a commit changed, and shows how one clicked changed", async () => {
    localStorage.setItem("matrix.gitHistoryOpen", "1");
    vi.mocked(Git.CommitFiles).mockResolvedValue([
      { path: "src/app.ts", origPath: "", status: "M", added: 3, deleted: 1 },
      { path: "logo.png", origPath: "", status: "A", added: -1, deleted: -1 },
      { path: "old.txt", origPath: "", status: "D", added: 0, deleted: 2 },
      { path: "lib/new.go", origPath: "lib/old.go", status: "R", added: 0, deleted: 0 },
    ]);
    vi.mocked(FS.ReadFile).mockResolvedValue(content("code"));
    const user = userEvent.setup();
    render(<GitHistory status={gitStatus()} />);
    await user.click(await screen.findByRole("button", { name: /Add login/ }));

    const list = await screen.findByRole("list", { name: "Changed files" });
    const files = () => within(list).getAllByRole("listitem");
    await vi.waitFor(() => expect(files()).toHaveLength(4));
    expect(Git.CommitFiles).toHaveBeenCalledWith("c1", "/repo", "Add login".padEnd(40, "0"));
    expect(files().map((li) => li.textContent)).toEqual(["app.tssrc+3 −1M", "logo.pngbinaryA", "old.txt−2D", "new.golibR"]);
    expect(files()[3]).toHaveAttribute("title", expect.stringContaining("lib/old.go → lib/new.go — Renamed"));
    expect(files().map((li) => li.querySelector("[data-icon]")?.getAttribute("data-icon"))).toEqual(["fileCode", "fileImage", "fileText", "fileCode"]);

    // A file shows how the commit changed it.
    await user.click(files()[2]);
    const key = `diff:${"Add login".padEnd(40, "0")}:old.txt`;
    expect(useApp.getState()).toMatchObject({
      active: key,
      diffs: [
        {
          key,
          root: "/repo",
          commit: { hash: "Add login".padEnd(40, "0"), subject: "Add login" },
          file: { path: "old.txt", status: "D" },
          staged: false,
        },
      ],
    });
    expect(within(files()[2]).queryByRole("button", { name: "Open the file as it is now" })).not.toBeInTheDocument();

    // Or opens as it is now.
    await user.click(within(files()[0]).getByRole("button", { name: "Open the file as it is now" }));
    await vi.waitFor(() => expect(useApp.getState().active).toBe("/repo/src/app.ts"));
    expect(useApp.getState().diffs).toHaveLength(1);
  });

  it("says why the files could not be listed", async () => {
    localStorage.setItem("matrix.gitHistoryOpen", "1");
    vi.mocked(Git.CommitFiles).mockRejectedValue(new Error("bad object"));
    const user = userEvent.setup();
    render(<GitHistory status={gitStatus()} />);
    await user.click(await screen.findByRole("button", { name: /Initial commit/ }));
    expect(await screen.findByText("bad object")).toBeInTheDocument();
  });

  it("loads more commits when asked", async () => {
    localStorage.setItem("matrix.gitHistoryOpen", "1");
    const many = Array.from({ length: HISTORY_PAGE + 1 }, (_, i) => commitEntry(`c${i}`));
    vi.mocked(Git.Log).mockResolvedValue(many);
    const user = userEvent.setup();
    render(<GitHistory status={gitStatus()} />);
    await screen.findByText("c0");
    expect(rows()).toHaveLength(HISTORY_PAGE);
    vi.mocked(Git.Log).mockResolvedValue(many.slice(0, HISTORY_PAGE + 1));
    await user.click(screen.getByRole("button", { name: "Show more" }));
    expect(Git.Log).toHaveBeenLastCalledWith("c1", "/repo", 2 * HISTORY_PAGE + 1);
    await vi.waitFor(() => expect(rows()).toHaveLength(HISTORY_PAGE + 1));
    expect(screen.queryByRole("button", { name: "Show more" })).not.toBeInTheDocument();
  });

  it("reads the history again when HEAD moves", async () => {
    localStorage.setItem("matrix.gitHistoryOpen", "1");
    const { rerender } = render(<GitHistory status={gitStatus({ commit: "aaaaaaa" })} />);
    await screen.findByText("Initial commit");
    rerender(<GitHistory status={gitStatus({ commit: "aaaaaaa", files: [] })} />);
    expect(Git.Log).toHaveBeenCalledOnce();

    vi.mocked(Git.Log).mockResolvedValue([commitEntry("Newer"), commitEntry("Initial commit")]);
    rerender(<GitHistory status={gitStatus({ commit: "bbbbbbb" })} />);
    expect(await screen.findByText("Newer")).toBeInTheDocument();
  });

  it("says when there are no commits, and why it failed", async () => {
    localStorage.setItem("matrix.gitHistoryOpen", "1");
    vi.mocked(Git.Log).mockResolvedValue([]);
    const { rerender } = render(<GitHistory status={gitStatus()} />);
    await screen.findByText("No commits yet.");
    vi.mocked(Git.Log).mockRejectedValue(new Error("bad object HEAD"));
    await act(async () => rerender(<GitHistory status={gitStatus({ commit: "ccccccc" })} />));
    expect(await screen.findByText("bad object HEAD")).toBeInTheDocument();
  });
});

describe("timeAgo", () => {
  const now = Date.parse("2026-12-11T12:00:00Z");
  const ago = (seconds: number) => timeAgo(new Date(now - seconds * 1000), now);

  it("uses the largest unit that fits", () => {
    expect(ago(10)).toBe("now");
    expect(ago(5 * 60)).toBe("5 min. ago");
    expect(ago(3 * 3600)).toBe("3 hr. ago");
    expect(ago(24 * 3600)).toBe("yesterday");
    expect(ago(14 * 24 * 3600)).toBe("2 wk. ago");
    expect(ago(400 * 24 * 3600)).toBe("last yr.");
  });
});
