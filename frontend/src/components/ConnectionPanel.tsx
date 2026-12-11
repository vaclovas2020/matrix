import { useEffect, useState, type FormEvent } from "react";
import { FS, SSH, errMsg, type Host } from "../api";
import { connect } from "../connect";
import { forgetRecent, loadRecent, openFolder, openLocal, openLocalFolder, toast, useApp, type Recent } from "../store";
import { Button, Icon, IconButton, SectionHeader, inputClass } from "./ui";

/** Shown when not connected: recent workspaces, local files, hosts from ~/.ssh/config, and a manual form. */
export function ConnectionPanel() {
  const [hosts, setHosts] = useState<Host[]>([]);
  const [recent, setRecent] = useState<Recent[]>(loadRecent);
  const [busy, setBusy] = useState<string | null>(null);
  const [host, setHost] = useState("");
  const [user, setUser] = useState("");
  const [port, setPort] = useState("");

  useEffect(() => {
    SSH.ListHosts()
      .then((h) => setHosts(h ?? []))
      .catch(() => setHosts([]));
  }, []);

  async function run(key: string, fn: () => Promise<unknown>) {
    if (busy) return;
    setBusy(key);
    try {
      await fn();
    } finally {
      setBusy(null);
    }
  }

  const openRecent = (r: Recent) =>
    run(`recent:${r.label}:${r.root}`, async () => {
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
        openFolder(conn, await FS.ResolveDir(conn.id, r.root));
      } catch (e) {
        toast(`${r.root}: ${errMsg(e)}`, true);
      }
    });

  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (!host.trim()) return;
    void run("form", () => connect({ host: host.trim(), user: user.trim(), port: Number(port) || 0 }));
  };

  return (
    <div className="flex h-full flex-col overflow-y-auto">
      {recent.length > 0 && (
        <>
          <SectionHeader>Recent</SectionHeader>
          <ul className="mb-2">
            {recent.map((r) => {
              const key = `recent:${r.label}:${r.root}`;
              return (
                <li key={key} className="group flex items-center gap-2 px-3 py-1 hover:bg-hover">
                  <button className="flex min-w-0 flex-1 items-center gap-2 text-left" onClick={() => openRecent(r)} disabled={!!busy}>
                    <Icon name="folder" className="size-4 text-fg-muted" />
                    <span className="min-w-0">
                      <span className="block truncate">{r.root.split("/").filter(Boolean).pop() ?? "/"}</span>
                      <span className="block truncate text-[11px] text-fg-muted">
                        {busy === key ? (r.local ? "Opening…" : "Connecting…") : `${r.label}  ${r.root}`}
                      </span>
                    </span>
                  </button>
                  <IconButton
                    icon="close"
                    title="Remove from recent"
                    className="invisible group-hover:visible"
                    onClick={() => {
                      forgetRecent(r);
                      setRecent(loadRecent());
                    }}
                  />
                </li>
              );
            })}
          </ul>
        </>
      )}

      <SectionHeader>This Mac</SectionHeader>
      <button
        className="mb-2 flex w-full items-center gap-2 px-3 py-1 text-left hover:bg-hover disabled:opacity-60"
        disabled={!!busy}
        onClick={() => void openLocal()}
      >
        <Icon name="folder" className="size-4 text-fg-muted" />
        <span className="min-w-0 flex-1 truncate">Open File or Folder…</span>
        <span className="text-[11px] text-fg-muted">⌘O</span>
      </button>

      <SectionHeader>SSH hosts</SectionHeader>
      {hosts.length === 0 && <p className="px-3 pb-2 text-fg-muted">No hosts in ~/.ssh/config.</p>}
      <ul className="mb-2">
        {hosts.map((h) => (
          <li key={h.alias}>
            <button
              className="flex w-full items-center gap-2 px-3 py-1 text-left hover:bg-hover disabled:opacity-60"
              disabled={!!busy}
              onClick={() => run(`host:${h.alias}`, () => connect({ host: h.alias, user: "", port: 0 }))}
            >
              <Icon name="server" className="size-4 text-fg-muted" />
              <span className="min-w-0">
                <span className="block truncate">{h.alias}</span>
                <span className="block truncate text-[11px] text-fg-muted">
                  {busy === `host:${h.alias}` ? "Connecting…" : `${h.user}@${h.hostName}${h.port !== 22 ? `:${h.port}` : ""}`}
                </span>
              </span>
            </button>
          </li>
        ))}
      </ul>

      <SectionHeader>Connect</SectionHeader>
      <form onSubmit={submit} className="flex flex-col gap-2 px-3 pb-4">
        <input className={inputClass} placeholder="host or user@host:port" value={host} onChange={(e) => setHost(e.target.value)} autoCapitalize="off" autoCorrect="off" spellCheck={false} />
        <div className="flex gap-2">
          <input className={inputClass} placeholder="user (optional)" value={user} onChange={(e) => setUser(e.target.value)} autoCapitalize="off" autoCorrect="off" spellCheck={false} />
          <input className={`${inputClass} w-20!`} placeholder="22" inputMode="numeric" value={port} onChange={(e) => setPort(e.target.value.replace(/\D/g, ""))} />
        </div>
        <Button type="submit" variant="primary" disabled={!!busy || !host.trim()}>
          {busy === "form" ? "Connecting…" : "Connect"}
        </Button>
        <p className="text-[11px] leading-snug text-fg-muted">
          Uses ssh-agent and keys from ~/.ssh (and IdentityFile from ~/.ssh/config). You’ll be asked for a password or key passphrase if needed.
        </p>
      </form>
    </div>
  );
}

/** Shown after connecting, before a folder is opened. */
export function FolderPicker() {
  const conn = useApp((s) => s.conn)!;
  const recent = loadRecent().filter((r) => r.label === conn.label);
  const [path, setPath] = useState(recent[0]?.root ?? conn.home);
  const [busy, setBusy] = useState(false);

  async function open(p: string) {
    setBusy(true);
    try {
      openFolder(conn, await FS.ResolveDir(conn.id, p));
    } catch (e) {
      toast(errMsg(e), true);
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="flex flex-col gap-2 p-3">
      <p className="text-fg-muted">
        Connected to <span className="text-fg">{conn.label}</span>
      </p>
      <form
        className="flex flex-col gap-2"
        onSubmit={(e) => {
          e.preventDefault();
          void open(path);
        }}
      >
        <label className="text-[11px] font-semibold tracking-wide text-fg-muted uppercase">Remote folder</label>
        <input className={inputClass} value={path} onChange={(e) => setPath(e.target.value)} autoFocus spellCheck={false} autoCapitalize="off" autoCorrect="off" />
        <Button type="submit" variant="primary" disabled={busy}>
          {busy ? "Opening…" : "Open Folder"}
        </Button>
      </form>
      {recent.length > 0 && (
        <ul className="mt-2">
          {recent.map((r) => (
            <li key={r.root}>
              <button className="w-full truncate rounded px-2 py-1 text-left text-fg-muted hover:bg-hover hover:text-fg" onClick={() => open(r.root)}>
                {r.root}
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
