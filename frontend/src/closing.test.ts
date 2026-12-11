import { beforeEach, expect, it, vi } from "vitest";
import { Windows } from "./api";
import { answerCloseRequest, setLeaving } from "./closing";
import { useApp } from "./store";
import { openFileTab } from "./test/fixtures";
import { emit } from "./test/wails-runtime";

vi.mock("./buffers");
vi.mock("./terminals");

const state = useApp.getState;
const unsavedFile = (dirty = true) => useApp.setState({ files: [openFileTab("/repo/a", { dirty })] });
const dialog = () => vi.waitUntil(() => state().dialog);

beforeEach(() => {
  setLeaving(false);
  useApp.setState(useApp.getInitialState(), true);
  vi.mocked(Windows.SetUnsaved).mockClear();
});

it("tells Go whenever the window gets or loses unsaved files", () => {
  unsavedFile();
  unsavedFile(); // still unsaved: nothing new to say
  useApp.setState({ cursor: { line: 2, col: 1 } });
  expect(vi.mocked(Windows.SetUnsaved).mock.calls).toEqual([[true]]);
  unsavedFile(false);
  expect(vi.mocked(Windows.SetUnsaved).mock.calls).toEqual([[true], [false]]);
});

it("asks before the window closes and passes the answer on", async () => {
  unsavedFile();
  let handled = emit("window:close-requested");
  (await dialog()).resolve("cancel");
  await handled;
  expect(Windows.AnswerClose).toHaveBeenLastCalledWith(false);

  handled = emit("window:close-requested");
  (await dialog()).resolve("discard");
  await handled;
  expect(Windows.AnswerClose).toHaveBeenLastCalledWith(true);
});

it("lets the window close without asking when nothing is unsaved", async () => {
  await answerCloseRequest();
  expect(state().dialog).toBeNull();
  expect(Windows.AnswerClose).toHaveBeenCalledWith(true);
});

it("asks once while the question is open", async () => {
  unsavedFile();
  const first = answerCloseRequest();
  await answerCloseRequest(); // the window's close button clicked again
  (await dialog()).resolve("discard");
  await first;
  expect(Windows.AnswerClose).toHaveBeenCalledOnce();
});

it("doesn't fail when the window is already gone", async () => {
  vi.mocked(Windows.AnswerClose).mockRejectedValue(new Error("window closed"));
  await expect(answerCloseRequest()).resolves.toBeUndefined();
});

it("a window the user is leaving has nothing unsaved to ask about", () => {
  unsavedFile();
  setLeaving(true);
  setLeaving(false);
  expect(vi.mocked(Windows.SetUnsaved).mock.calls).toEqual([[true], [false], [true]]);
});
