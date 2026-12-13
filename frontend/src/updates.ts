// Silent auto-update: the Go side checks GitHub Releases, downloads, verifies and
// stages new versions on its own. The UI only shows a "Restart to update" button
// once one is ready, and lets the user check manually from the menu.
import { Events } from "@wailsio/runtime";
import { Updates, Windows, errMsg, type UpdateStatus } from "./api";
import { setLeaving } from "./closing";
import { confirmDialog, confirmDiscardAll, toast, useApp } from "./store";

function apply(s: UpdateStatus) {
  useApp.setState((st) => ({ update: { ...st.update, version: s.version, enabled: s.enabled, ready: s.readyVersion } }));
}

function setBusy(busy: boolean) {
  useApp.setState((st) => ({ update: { ...st.update, busy } }));
}

export async function loadUpdateStatus() {
  try {
    apply(await Updates.Status());
  } catch {
    // bindings unavailable (e.g. plain browser) — ignore
  }
}

/**
 * "Check for Updates…" from the app menu, which says "Restart to Update…" once an update is
 * ready: then it offers the restart, as the status bar's button does.
 */
export async function checkForUpdates() {
  const { update } = useApp.getState();
  if (update.ready) {
    void restartToUpdate();
    return;
  }
  if (!update.enabled) {
    toast(`Updates are turned off in development builds (version ${update.version || "dev"}).`);
    return;
  }
  if (update.busy) {
    toast("Already checking for updates…");
    return;
  }
  setBusy(true);
  toast("Checking for updates…");
  try {
    const status = await Updates.CheckNow();
    apply(status);
    if (status.readyVersion) toast(`Matrix ${status.readyVersion} is ready. Restart to finish updating.`);
    else toast(`You're up to date (Matrix ${status.version}).`);
  } catch (e) {
    toast(`Update check failed: ${errMsg(e)}`, true);
  } finally {
    setBusy(false);
  }
}

/** Restarts into the staged update, after making sure nothing is lost. */
export async function restartToUpdate() {
  const { update, terms } = useApp.getState();
  if (!update.ready) return;
  // Quitting asks those windows, and stopping a restart halfway leaves the update stuck.
  if (await Windows.UnsavedElsewhere().catch(() => false)) {
    toast("Another Matrix window has unsaved changes. Save or close them, then restart.", true);
    return;
  }
  const running = terms.filter((t) => !t.exited).length;
  const choice = await confirmDialog(
    `Restart to update to Matrix ${update.ready}?`,
    running
      ? `Matrix will quit and reopen. ${running} open terminal session(s), including any running Claude Code, will be closed.`
      : "Matrix will quit and reopen with the new version.",
    [
      { id: "restart", label: "Restart Now", primary: true },
      { id: "later", label: "Later" },
    ],
  );
  if (choice !== "restart") return;
  if (!(await confirmDiscardAll())) return;
  // The user has answered for this window already.
  setLeaving(true);
  try {
    await Updates.Restart();
  } catch (e) {
    setLeaving(false);
    toast(`Could not restart: ${errMsg(e)}`, true);
  }
}

Events.On("wails:updater:update-ready", (ev) => {
  const version = (ev.data as { version?: string } | null)?.version;
  if (version) useApp.setState((st) => ({ update: { ...st.update, ready: version } }));
});
Events.On("menu:check-updates", () => void checkForUpdates());
