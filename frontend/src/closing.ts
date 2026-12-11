// A window with unsaved files asks before it closes, also when the app quits. Go keeps
// such a window open and sends "window:close-requested"; the answer goes back with
// AnswerClose. Go learns which windows have unsaved files from SetUnsaved.
import { Events } from "@wailsio/runtime";
import { Windows } from "./api";
import { confirmDiscardAll, useApp } from "./store";

/** Set once the user has let this window lose its unsaved files, e.g. to restart. */
let leaving = false;
let reported = false;

function reportUnsaved() {
  const unsaved = !leaving && useApp.getState().files.some((f) => f.dirty);
  if (unsaved === reported) return;
  reported = unsaved;
  void Windows.SetUnsaved(unsaved).catch(() => {});
}

/** Lets this window close without asking (true), or makes it ask again (false). */
export function setLeaving(value: boolean) {
  leaving = value;
  reportUnsaved();
}

let asking = false;

/** Asks the user whether this window may close with its unsaved files, and tells Go. */
export async function answerCloseRequest() {
  if (asking) return;
  asking = true;
  try {
    await Windows.AnswerClose(await confirmDiscardAll());
  } catch {
    // The window is gone, or the backend isn't there.
  } finally {
    asking = false;
  }
}

useApp.subscribe(reportUnsaved);
Events.On("window:close-requested", () => answerCloseRequest());
