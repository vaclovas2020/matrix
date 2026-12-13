import { act, fireEvent, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, expect, it, vi } from "vitest";
import { useApp } from "../store";
import { openFileTab, remote } from "../test/fixtures";
import { ImageView } from "./ImageView";

vi.mock("../buffers");
vi.mock("../terminals");

const file = (mtime = 1) => openFileTab("/repo/logo.png", { mtime, image: { size: 2048 } });
const img = () => screen.getByRole("img", { name: "logo.png" }) as HTMLImageElement;

/** jsdom doesn't load images: pretends this one loaded with a size. */
function load(width: number, height: number) {
  Object.defineProperties(img(), { naturalWidth: { value: width, configurable: true }, naturalHeight: { value: height, configurable: true } });
  fireEvent.load(img());
}

beforeEach(() => {
  useApp.setState({ ...useApp.getInitialState(), conn: remote, root: "/repo" }, true);
});

it("loads the image from the connection, and says its size", () => {
  render(<ImageView file={file()} />);
  expect(img()).toHaveAttribute("src", "/_matrix/image?conn=c1&path=%2Frepo%2Flogo.png&v=1");
  expect(screen.getByText("2.0 KB")).toBeInTheDocument();
  load(640, 480);
  expect(screen.getByText("640 × 480")).toBeInTheDocument();
});

it("switches between fitting the tab and the actual size", async () => {
  render(<ImageView file={file()} />);
  expect(img()).toHaveClass("max-w-full");
  await userEvent.click(img());
  expect(img()).toHaveClass("max-w-none");
  expect(screen.getByText("Actual size · click to fit")).toBeInTheDocument();
  await userEvent.click(img());
  expect(screen.getByText("Click for actual size")).toBeInTheDocument();
});

it("says when it can't be shown, and tries again when the file changes", () => {
  const { rerender } = render(<ImageView file={file()} />);
  load(10, 10);
  fireEvent.error(img());
  expect(screen.getByText("This image can’t be shown.")).toBeInTheDocument();
  rerender(<ImageView file={file(2)} />);
  expect(img()).toHaveAttribute("src", expect.stringContaining("v=2"));
  // The size was of the image before.
  expect(screen.queryByText("10 × 10")).not.toBeInTheDocument();
});

it("needs a connection", () => {
  render(<ImageView file={file()} />);
  act(() => useApp.setState({ conn: null }));
  expect(screen.getByText("Reconnect to show this image.")).toBeInTheDocument();
});
