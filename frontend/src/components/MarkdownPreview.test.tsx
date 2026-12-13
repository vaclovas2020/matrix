import { act, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, expect, it, vi } from "vitest";
import { Browser } from "@wailsio/runtime";
import { FS } from "../api";
import * as buffers from "../buffers";
import { useApp } from "../store";
import { content, remote } from "../test/fixtures";
import { MarkdownPreview } from "./MarkdownPreview";

vi.mock("../buffers");
vi.mock("../terminals");

const path = "/repo/docs/guide.md";

/** A stand-in for the file's Monaco model. */
function model(text: string) {
  const listeners = new Set<() => void>();
  const m = {
    getValue: () => text,
    onDidChangeContent: (cb: () => void) => (listeners.add(cb), { dispose: () => listeners.delete(cb) }),
    /** Changes the text, as an edit or a reload would. */
    set(next: string) {
      text = next;
      listeners.forEach((cb) => cb());
    },
    listeners,
  };
  vi.mocked(buffers.get).mockReturnValue({ model: m } as unknown as ReturnType<typeof buffers.get>);
  return m;
}

beforeEach(() => {
  useApp.setState({ ...useApp.getInitialState(), conn: remote, root: "/repo" }, true);
});

it("shows the text as it reads, and follows changes to it", () => {
  const m = model("# Guide\n\nSome **bold** text.");
  const { unmount } = render(<MarkdownPreview path={path} />);
  expect(screen.getByRole("heading", { name: "Guide" })).toHaveAttribute("id", "user-content-guide");
  expect(screen.getByText("bold").tagName).toBe("STRONG");
  act(() => m.set("# Changed"));
  expect(screen.getByRole("heading", { name: "Changed" })).toBeInTheDocument();
  unmount();
  expect(m.listeners.size).toBe(0);
});

it("loads images of the workspace from the connection", () => {
  model("![shot](../shot.png)");
  render(<MarkdownPreview path={path} />);
  expect(screen.getByRole("img", { name: "shot" })).toHaveAttribute("src", "/_matrix/image?conn=c1&path=%2Frepo%2Fshot.png&v=0");
});

it("shows nothing for a file it has no text of", () => {
  vi.mocked(buffers.get).mockReturnValue(undefined);
  const { container } = render(<MarkdownPreview path={path} />);
  expect(container.querySelector("article")).toBeEmptyDOMElement();
});

it("follows links without leaving the app", async () => {
  model("# Top\n\n[site](https://example.com) [other](../README.md) [up](#top) [bad](javascript:alert(1)) plain");
  vi.mocked(FS.ReadFile).mockResolvedValue(content("readme"));
  const scrolled = vi.spyOn(Element.prototype, "scrollIntoView");
  const user = userEvent.setup();
  render(<MarkdownPreview path={path} />);

  await user.click(screen.getByText("site"));
  expect(Browser.OpenURL).toHaveBeenCalledWith("https://example.com");
  await user.click(screen.getByText("other"));
  await vi.waitFor(() => expect(FS.ReadFile).toHaveBeenCalledWith("c1", "/repo/README.md"));
  await user.click(screen.getByText("up"));
  expect(scrolled).toHaveBeenCalledOnce();
  await user.click(screen.getByText("bad"));
  await user.click(screen.getByText(/plain/));
  expect(Browser.OpenURL).toHaveBeenCalledOnce();
});
