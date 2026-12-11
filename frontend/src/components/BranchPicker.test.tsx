import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { Git } from "../api";
import { useGit } from "../git";
import { useApp } from "../store";
import { branch, gitStatus, remote } from "../test/fixtures";
import { BranchPicker, PullButton, PushButton } from "./BranchPicker";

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

  it("doesn't offer to create a branch that exists", async () => {
    const { user } = await open();
    await user.keyboard("fix");
    expect(items()).toEqual(["fix"]);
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
