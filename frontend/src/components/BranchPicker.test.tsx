import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { Git } from "../api";
import { useGit } from "../git";
import { useApp } from "../store";
import { branch, deferred, gitStatus, remote, tag } from "../test/fixtures";
import { BranchPicker, FetchButton, PullButton, PushButton } from "./BranchPicker";

beforeEach(() => {
  useApp.setState({ ...useApp.getInitialState(), conn: remote, root: "/repo" }, true);
  useGit.setState({ ...useGit.getInitialState(), status: gitStatus() }, true);
  vi.mocked(Git.Status).mockResolvedValue(gitStatus());
  vi.mocked(Git.Branches).mockResolvedValue([branch("main"), branch("feature"), branch("fix"), branch("origin/old", true)]);
});

describe("BranchPicker", () => {
  const open = async () => {
    const user = userEvent.setup();
    render(<BranchPicker />);
    await user.click(screen.getByRole("button", { name: "main" }));
    await screen.findByRole("button", { name: "feature" });
    return { user, input: screen.getByPlaceholderText("Find or create a branch") };
  };
  const items = () => screen.getAllByRole("listitem").map((li) => li.textContent);

  it("lists the other branches and switches to the one clicked", async () => {
    const { user } = await open();
    expect(items()).toEqual(["feature", "fix", "origin/old"]);
    await user.click(screen.getByRole("button", { name: "origin/old" }));
    expect(Git.Switch).toHaveBeenCalledWith("c1", "/repo", branch("origin/old", true));
    expect(screen.queryByRole("list")).not.toBeInTheDocument();
  });

  it("works with the keyboard", async () => {
    const { user, input } = await open();
    expect(input).toHaveFocus();
    await user.keyboard("{ArrowDown}{Enter}");
    expect(Git.Switch).toHaveBeenCalledWith("c1", "/repo", branch("fix"));
  });

  it("creates a branch, with dashes for spaces", async () => {
    const { user } = await open();
    await user.keyboard("my new idea");
    expect(items()).toEqual(["Create branch “my-new-idea”"]);
    await user.keyboard("{Enter}");
    expect(Git.CreateBranch).toHaveBeenCalledWith("c1", "/repo", "my-new-idea");
  });

  it("deletes a local branch after asking", async () => {
    const { user } = await open();
    expect(screen.queryByRole("button", { name: "Delete branch origin/old" })).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Delete branch feature" })).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Delete branch fix" }));
    expect(screen.queryByRole("list")).not.toBeInTheDocument();
    expect(Git.Switch).not.toHaveBeenCalled();
    const dialog = await vi.waitUntil(() => useApp.getState().dialog);
    expect(dialog.title).toBe("Delete branch “fix”?");
    dialog.resolve("delete");
    await vi.waitFor(() => expect(Git.DeleteBranch).toHaveBeenCalledWith("c1", "/repo", "fix", false));
  });

  it("lists tags after the branches and switches to the one clicked", async () => {
    vi.mocked(Git.Branches).mockResolvedValue([branch("main"), branch("feature"), tag("v2"), tag("main")]);
    const { user } = await open();
    expect(items()).toEqual(["feature", "v2", "main"]);
    await user.click(screen.getByRole("button", { name: "v2" }));
    expect(Git.Switch).toHaveBeenCalledWith("c1", "/repo", tag("v2"));
  });

  it("deletes a tag after asking", async () => {
    vi.mocked(Git.Branches).mockResolvedValue([branch("main"), branch("feature"), tag("v1")]);
    vi.mocked(Git.DeleteTag).mockResolvedValue({ remotes: [] });
    const { user } = await open();
    await user.click(screen.getByRole("button", { name: "Delete tag v1" }));
    const dialog = await vi.waitUntil(() => useApp.getState().dialog);
    expect(dialog.title).toBe("Delete tag “v1”?");
    dialog.resolve("delete");
    await vi.waitFor(() => expect(Git.DeleteTag).toHaveBeenCalledWith("c1", "/repo", "v1"));
  });

  it("can create a branch named like a tag", async () => {
    vi.mocked(Git.Branches).mockResolvedValue([branch("main"), branch("feature"), tag("v1")]);
    const { user } = await open();
    await user.keyboard("v1");
    expect(items()).toEqual(["v1", "Create branch “v1”"]);
  });

  it("names the tag that HEAD is detached at", () => {
    useGit.setState({ status: gitStatus({ branch: "", tag: "v1" }) });
    render(<BranchPicker />);
    expect(screen.getByRole("button", { name: "Detached at v1" })).toBeInTheDocument();
  });

  it("doesn't offer to delete the default branch", async () => {
    useGit.setState({ status: gitStatus({ branch: "feature" }) });
    vi.mocked(Git.Branches).mockResolvedValue([branch("main", false, true), branch("feature"), branch("fix")]);
    const user = userEvent.setup();
    render(<BranchPicker />);
    await user.click(screen.getByRole("button", { name: "feature" }));
    await screen.findByRole("button", { name: "main" });
    expect(screen.queryByRole("button", { name: "Delete branch main" })).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Delete branch fix" })).toBeInTheDocument();
  });

  it("doesn't offer to create a branch that exists", async () => {
    const { user } = await open();
    await user.keyboard("fix");
    expect(items()).toEqual(["fix"]);
  });

  describe("updating from the remote", () => {
    /** Keeps the fetch waiting until the test ends it. */
    const holdFetch = () => {
      const { promise, resolve, reject } = deferred();
      vi.mocked(Git.Fetch).mockReturnValue(promise as ReturnType<typeof Git.Fetch>);
      return { resolve, reject };
    };

    it("shows the known branches at once, then drops deleted ones", async () => {
      const fetch = holdFetch();
      await open();
      expect(items()).toEqual(["feature", "fix", "origin/old"]);
      vi.mocked(Git.Branches).mockResolvedValue([branch("main"), branch("feature"), branch("fix"), branch("origin/new", true)]);
      fetch.resolve();
      await vi.waitFor(() => expect(items()).toEqual(["feature", "fix", "origin/new"]));
      expect(Git.Fetch).toHaveBeenCalledExactlyOnceWith("c1", "/repo");
    });

    it("keeps the same branch selected when others disappear", async () => {
      const fetch = holdFetch();
      const { user } = await open();
      await user.keyboard("{ArrowDown}");
      vi.mocked(Git.Branches).mockResolvedValue([branch("main"), branch("fix"), branch("zeta")]);
      fetch.resolve();
      await vi.waitFor(() => expect(items()).toEqual(["fix", "zeta"]));
      await user.keyboard("{Enter}");
      expect(Git.Switch).toHaveBeenCalledWith("c1", "/repo", branch("fix"));
    });

    it("stays usable offline", async () => {
      const fetch = holdFetch();
      const { user } = await open();
      fetch.reject(new Error("could not resolve host"));
      await user.click(screen.getByRole("button", { name: "feature" }));
      expect(Git.Switch).toHaveBeenCalledWith("c1", "/repo", branch("feature"));
      expect(useApp.getState().toast).toBeNull();
    });

    it("doesn't fetch without a remote", async () => {
      useGit.setState({ status: gitStatus({ upstream: "", hasRemote: false }) });
      await open();
      await vi.waitFor(() => expect(Git.Branches).toHaveBeenCalledTimes(2));
      expect(Git.Fetch).not.toHaveBeenCalled();
    });
  });

  it("closes and says why when the branches can't be listed", async () => {
    vi.mocked(Git.Branches).mockRejectedValue(new Error("not a git repository"));
    const user = userEvent.setup();
    render(<BranchPicker />);
    await user.click(screen.getByRole("button", { name: "main" }));
    await vi.waitFor(() => expect(screen.queryByPlaceholderText("Find or create a branch")).not.toBeInTheDocument());
    expect(useApp.getState().toast).toMatchObject({ text: "not a git repository", error: true });
  });

  it("closes on Escape", async () => {
    const { user } = await open();
    await user.keyboard("{Escape}");
    expect(screen.queryByRole("list")).not.toBeInTheDocument();
    expect(Git.Switch).not.toHaveBeenCalled();
  });

  it("is disabled during a rebase and hidden outside a repository", () => {
    useGit.setState({ status: gitStatus({ branch: "", operation: "rebase" }) });
    const { rerender, container } = render(<BranchPicker />);
    expect(screen.getByRole("button", { name: "Rebasing at abc1234" })).toBeDisabled();
    useGit.setState({ status: gitStatus({ repo: false }) });
    rerender(<BranchPicker />);
    expect(container).toBeEmptyDOMElement();
  });
});

describe("FetchButton", () => {
  it("fetches and shows that it's busy", async () => {
    const { promise, resolve } = deferred();
    vi.mocked(Git.Fetch).mockReturnValue(promise as ReturnType<typeof Git.Fetch>);
    render(<FetchButton />);
    await userEvent.click(screen.getByRole("button", { name: "Fetch from the remote" }));
    expect(Git.Fetch).toHaveBeenCalledWith("c1", "/repo");
    expect(screen.getByRole("button", { name: "Fetching…" })).toBeDisabled();
    resolve();
    expect(await screen.findByRole("button", { name: "Fetch from the remote" })).toBeEnabled();
    expect(useApp.getState().toast?.text).toBe("Fetched");
  });

  it("is hidden without a remote", () => {
    useGit.setState({ status: gitStatus({ upstream: "", hasRemote: false }) });
    expect(render(<FetchButton />).container).toBeEmptyDOMElement();
  });
});

describe("PullButton and PushButton", () => {
  it("show how many commits are waiting", async () => {
    useGit.setState({ status: gitStatus({ behind: 3 }) });
    render(<PullButton />);
    const button = screen.getByRole("button", { name: "Pull from origin/main" });
    expect(button).toHaveTextContent("3");
    await userEvent.click(button);
    expect(Git.Pull).toHaveBeenCalledWith("c1", "/repo");
  });

  it("push is only there when it can work", async () => {
    const { container, unmount } = render(<PushButton />);
    expect(container).toBeEmptyDOMElement();
    unmount();
    useGit.setState({ status: gitStatus({ ahead: 2 }) });
    render(<PushButton />);
    await userEvent.click(screen.getByRole("button", { name: "Push to origin/main" }));
    expect(Git.Push).toHaveBeenCalledWith("c1", "/repo");
  });
});
