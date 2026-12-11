import { Events } from "@wailsio/runtime";
import { SSH, basename, errMsg, type ConnectionInfo } from "./api";
import { confirmDialog, connectionLost, isLocal, promptText, setConnection, toast, useApp, type Target } from "./store";

/**
 * Connects, prompting for a key passphrase or password when the server needs one.
 * Returns null if the user cancelled or the connection failed (an error toast is shown).
 */
export async function connect(target: Target): Promise<ConnectionInfo | null> {
  const req = { host: target.host, user: target.user, port: target.port, password: "", keyPath: "", passphrase: "" };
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
        const p = await promptText(`Passphrase for ${basename(res.needPassphrase)}`, "", {
          label: res.needPassphrase,
          secret: true,
        });
        if (p === null) return null;
        req.passphrase = p;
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
