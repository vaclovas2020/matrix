// The File menu's workspace items: Open File or Folder…, SSH Hosts, Recent Workspaces and
// Close Workspace. The recent list is kept here, in localStorage, and shared by every
// window; Go shows it in the menu, so each change is sent to it. Picking an item sends an
// event to the window in front.
import { Events } from "@wailsio/runtime";
import { Menu } from "./api";
import { connectHostFromMenu, openRecentFromMenu } from "./connect";
import { clearRecent, disconnect, loadRecent, openLocal, recentChanged, recentKey, useApp, type Recent } from "./store";

/** How a recent workspace reads in the menu: its folder, then the machine it is on. */
export const menuLabel = (r: Recent) => `${r.root} — ${r.label}`;

/** Sends the list of recent workspaces to the menu. */
export async function reportRecent() {
  try {
    await Menu.SetRecent(loadRecent().map((r) => ({ key: recentKey(r), label: menuLabel(r) })));
  } catch {
    // The backend isn't there.
  }
}

void reportRecent();
useApp.subscribe((s, prev) => {
  if (s.recentVersion !== prev.recentVersion) void reportRecent();
});

// Another window changed the list.
window.addEventListener("storage", (e) => {
  if (e.key === null || e.key === "matrix.recent") recentChanged();
});

Events.On("menu:open-recent", (ev) => openRecentFromMenu(ev.data));
Events.On("menu:clear-recent", () => clearRecent());
Events.On("menu:close-workspace", () => disconnect());
Events.On("menu:open-local", () => {
  // ⌘O reaches the menu while a dialog is open too.
  if (!useApp.getState().dialog) return openLocal();
});
Events.On("menu:connect-host", (ev) => connectHostFromMenu(ev.data));
