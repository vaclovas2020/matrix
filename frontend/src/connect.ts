import { Events } from "@wailsio/runtime";
import { FS, SSH, basename, errMsg, type ConnectionInfo } from "./api";
import {
  closeWorkspaceToOpen,
  confirmDialog,
  connectionLost,
  dockRequest,
  isLocal,
  isOpenHere,
  loadRecent,
  openFolder,
  openLocal,
  openLocalFolder,
  promptText,
  promptWithOption,
  recentKey,
  setConnection,
  toast,
  useApp,
  workspaceToRestore,
  type Recent,
  type Target,
} from "./store";

/**
 * Connects, prompting for a key passphrase or password when the server needs one.
 * Returns null if the user cancelled or the connection failed (an error toast is shown).
 */
export async function connect(target: Target): Promise<ConnectionInfo | null> {
  const req = { host: target.host, user: target.user, port: target.port, password: "", keyPath: "", passphrase: "", rememberPassphrase: false };
  const who = `${target.user ? target.user + "@" : ""}${target.host}`;
  try {
    for (let attempt = 0; attempt < 5; attempt++) {
      const res = await SSH.Connect(req);
      if (res.connection) {
        if (isLocal(useApp.getState().conn)) {
          // A local folder was opened while connecting; don't take over its workspace.
          await SSH.Disconnect(res.connection.id);
          return null;
        }
        setConnection(res.connection, target);
        return res.connection;
      }
      if (res.needPassphrase) {
        const p = await promptWithOption(
          `Passphrase for ${basename(res.needPassphrase)}`,
          // In ssh-agent, the key is used without asking until the Mac restarts.
          { label: "Remember passphrase with ssh-agent", checked: true },
          { label: res.needPassphrase, secret: true },
        );
        if (p === null) return null;
        req.passphrase = p.value;
        req.rememberPassphrase = p.checked;
        continue;
      }
      if (res.needPassword) {
        if (res.error) toast(`${who}: ${res.error}`, true);
        const p = await promptText(`Password for ${who}`, "", { secret: true });
        if (p === null) return null;
        req.password = p;
        continue;
      }
      throw new Error(res.error || "connection failed");
    }
    throw new Error("too many authentication attempts");
  } catch (e) {
    toast(`Cannot connect to ${who}: ${errMsg(e)}`, true);
    return null;
  }
}

/** Reconnects to the current workspace's host after a dropped connection. */
export async function reconnect() {
  const target = useApp.getState().target;
  if (target) await connect(target);
}

/** Opens a recent workspace, connecting to its host first unless it is on this Mac. */
export async function openRecent(r: Recent) {
  if (r.local) {
    try {
      await openLocalFolder(await FS.ResolveDir("local", r.root));
    } catch (e) {
      toast(`${r.root}: ${errMsg(e)}`, true);
    }
    return;
  }
  const conn = await connect({ host: r.host, user: r.user, port: r.port });
  if (!conn) return;
  try {
    await openFolder(conn, await FS.ResolveDir(conn.id, r.root));
  } catch (e) {
    toast(`${r.root}: ${errMsg(e)}`, true);
  }
}

/**
 * Opens a workspace picked in File › Recent Workspaces in place of this window's one. Does
 * nothing if it is already open here, is no longer in the list, or another is still opening.
 */
export async function openRecentFromMenu(key: string) {
  const r = loadRecent().find((x) => recentKey(x) === key);
  if (!r || useApp.getState().restoring || isOpenHere(r)) return;
  useApp.setState({ restoring: key });
  try {
    // A local folder closes the workspace itself (see openLocalFolder).
    if (!r.local && !(await closeWorkspaceToOpen(`${r.root} on ${r.label}`))) return;
    await openRecent(r);
  } finally {
    useApp.setState({ restoring: null });
  }
}

/**
 * Connects to a host picked in File › SSH Hosts in place of this window's workspace. Does
 * nothing if this window is already connected to it, or a dialog or another workspace is
 * still open.
 */
export async function connectHostFromMenu(alias: string) {
  const s = useApp.getState();
  if (s.restoring || s.dialog || (s.conn && s.target?.host === alias)) return;
  useApp.setState({ restoring: `host:${alias}` });
  try {
    if (!(await closeWorkspaceToOpen(alias))) return;
    await connect({ host: alias, user: "", port: 0 });
  } finally {
    useApp.setState({ restoring: null });
  }
}

/**
 * Opens what this window should start with: what the Dock menu opened it for (see
 * dockRequest), or else the workspace that was open last, if it should (see
 * workspaceToRestore).
 */
export async function restoreWorkspace() {
  const request = dockRequest();
  if (request) return "host" in request ? connectHostFromMenu(request.host) : openLocal();
  const last = workspaceToRestore();
  if (!last) return;
  useApp.setState({ restoring: recentKey(last) });
  try {
    await openRecent(last);
  } finally {
    useApp.setState({ restoring: null });
  }
}

// Backend → frontend prompts and notifications.
Events.On("ssh:hostkey", async (ev) => {
  const p = ev.data;
  const choice = await confirmDialog(
    "Unknown host",
    `The authenticity of host ${p.host} can't be established. Trust it and add it to ~/.ssh/known_hosts?`,
    [
      { id: "trust", label: "Trust & Connect", primary: true },
      { id: "cancel", label: "Cancel" },
    ],
    `${p.keyType} key fingerprint:\n${p.fingerprint}`,
  );
  await SSH.ConfirmHostKey(p.requestId, choice === "trust");
});

Events.On("ssh:disconnected", (ev) => connectionLost(ev.data));
