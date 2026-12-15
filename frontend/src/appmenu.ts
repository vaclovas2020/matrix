// Keeps the app menu in step with this window. The window tells Go which items it can
// carry out now, so the menu enables only those while the window is in front: Undo, Redo
// and Find/Replace in the Edit menu (see edit.ts), and the Git menu, whose items run here.
// Auto-Pull and Auto-Fetch in the Git menu are settings, kept in the store: the window also
// tells Go whether they are checked.
import { Events } from "@wailsio/runtime";
import { Windows } from "./api";
import { editState, watchEdits } from "./edit";
import { fetchRemote, gitMenuState, pull, push, useGit } from "./git";
import { setAutoFetch, setAutoPull, useApp } from "./store";

/** Which items of the app menu this window can carry out now, and which are checked. */
export const menuState = () => {
  const { autoPull, autoFetch } = useApp.getState();
  return { ...editState(), ...gitMenuState(), autoPull, autoFetch };
};

/** What Go was told last, as JSON. */
let reported = "";
let pending = false;

/** Tells Go the menu state, once what changes it has settled, if it changed. */
export function reportMenuState() {
  if (pending) return;
  pending = true;
  setTimeout(() => {
    pending = false;
    const state = menuState();
    const json = JSON.stringify(state);
    if (json === reported) return;
    reported = json;
    Windows.SetMenuState(state).catch(() => {
      // The backend isn't there; try again next time.
      reported = "";
    });
  });
}

watchEdits(reportMenuState);
useGit.subscribe(reportMenuState);
useApp.subscribe((s, prev) => {
  if (s.conn !== prev.conn || s.autoPull !== prev.autoPull || s.autoFetch !== prev.autoFetch) reportMenuState();
});
reportMenuState();

Events.On("menu:pull", () => pull());
Events.On("menu:push", () => push());
Events.On("menu:fetch", () => fetchRemote());
Events.On("menu:auto-pull", (ev) => setAutoPull(ev.data));
Events.On("menu:auto-fetch", (ev) => setAutoFetch(ev.data));
