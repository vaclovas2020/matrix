// The window's title: the tab in front, where the workspace is, and the app. The title bar
// shows it, and the window gets it too, so the Dock and the Window menu tell windows apart.
import { Window } from "@wailsio/runtime";
import { BLANK_TITLE, isBlank, isLocal, isPage, pageTitle, termKey, useApp } from "./store";

type TitleState = Pick<ReturnType<typeof useApp.getState>, "conn" | "target" | "root" | "active" | "terms">;

/** e.g. "main.go — me@box:/srv/app — Matrix", or "Matrix" with no workspace open. */
export function windowTitle(s: TitleState): string {
  const term = s.terms.find((t) => termKey(t.id) === s.active);
  const name = isPage(s.active) ? pageTitle(s.active) : isBlank(s.active) ? BLANK_TITLE : (term?.title ?? s.active?.split("/").pop());
  const where = isLocal(s.conn) ? s.root : s.root ? `${s.conn?.label ?? s.target?.host ?? ""}:${s.root}` : s.conn?.label;
  return [name, where, "Matrix"].filter(Boolean).join(" — ");
}

let shown = "Matrix";

/** Gives the window the title the title bar shows, when it changed. */
export function syncWindowTitle() {
  const title = windowTitle(useApp.getState());
  if (title === shown) return;
  shown = title;
  void Window.SetTitle(title).catch(() => {});
}

useApp.subscribe(syncWindowTitle);
