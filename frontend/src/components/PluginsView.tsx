import { Events } from "@wailsio/runtime";
import { useCallback, useEffect, useRef, useState } from "react";
import { AppEvents, Plugins, errMsg, type Plugin, type PluginListing } from "../api";
import { syncPlugins, usePlugins } from "../plugins/host";
import { confirmDialog, toast } from "../store";
import { Button, Icon, inputClass } from "./ui";

export const MARKETPLACE_HOST = "marketplace.matrixcode.app";

const TRUST =
  "Plugins run inside Matrix with full access to your files, terminals and SSH connections. Only install plugins from people you trust.";

/** Asks before a plugin is installed, or replaces the version installed. */
async function confirmInstall(name: string, version: string, installed: string): Promise<boolean> {
  const replace = installed !== "";
  const choice = await confirmDialog(
    replace ? `Replace ${name}?` : `Install ${name}?`,
    replace ? `Replace ${name} ${installed} with ${version}? ${TRUST}` : `${name} ${version} will be installed and enabled. ${TRUST}`,
    [
      { id: "cancel", label: "Cancel" },
      { id: "install", label: replace ? "Replace" : "Install", primary: true },
    ],
  );
  return choice === "install";
}

/** Installs or updates a plugin from the marketplace, once the user agrees. */
async function installListing(l: PluginListing, installed: string): Promise<boolean> {
  if (!(await confirmInstall(l.name, l.version, installed))) return false;
  try {
    const p = await Plugins.InstallFromMarketplace(l.id);
    toast(`${installed ? "Updated" : "Installed"} ${p.name} ${p.version}.`);
    await syncPlugins();
    return true;
  } catch (e) {
    toast(`Cannot ${installed ? "update" : "install"} ${l.name}: ${errMsg(e)}`, true);
    return false;
  }
}

/** The switch for updating installed plugins from the marketplace in the background. */
function AutoUpdateSwitch() {
  const [on, setOn] = useState<boolean | null>(null);

  useEffect(() => {
    let live = true;
    const read = () =>
      void Plugins.AutoUpdate().then(
        (v) => live && setOn(v ?? true),
        () => live && setOn(null),
      );
    read();
    // Another window may change it.
    const off = Events.On(AppEvents.PluginsChanged, read);
    return () => {
      live = false;
      off();
    };
  }, []);

  const set = async (next: boolean) => {
    setOn(next);
    try {
      await Plugins.SetAutoUpdate(next);
    } catch (e) {
      setOn(!next);
      toast(`Cannot ${next ? "turn on" : "turn off"} automatic updates: ${errMsg(e)}`, true);
    }
  };

  return (
    <label className="flex items-center gap-1.5 text-[12px] text-fg-muted select-none">
      <input type="checkbox" role="switch" checked={on ?? false} disabled={on === null} onChange={(e) => void set(e.target.checked)} />
      Update plugins automatically
    </label>
  );
}

/** Whether a listing has every word of the search in its name, author, description or id. */
function matchesSearch(l: PluginListing, search: string): boolean {
  const text = [l.name, l.author, l.description, l.id].join("\n").toLowerCase();
  return search
    .toLowerCase()
    .split(/\s+/)
    .every((word) => text.includes(word));
}

/** Installs a plugin from a .zip or folder the user picks, once they agree. */
export async function installFromFile(): Promise<boolean> {
  try {
    const path = await Plugins.PickFile();
    if (!path) return false;
    const c = await Plugins.Inspect(path);
    if (!(await confirmInstall(c.name, c.version, c.installed))) return false;
    const p = await Plugins.InstallFile(path);
    toast(`Installed ${p.name} ${p.version}.`);
    await syncPlugins();
    return true;
  } catch (e) {
    toast(`Cannot install the plugin: ${errMsg(e)}`, true);
    return false;
  }
}

/** The Plugins tab: the plugins there are, to enable, disable or uninstall, and the marketplace's. */
export function PluginsView() {
  const list = usePlugins((s) => s.list);
  const [catalogue, setCatalogue] = useState<{ listings?: PluginListing[]; error?: string } | null>(null);

  const [search, setSearch] = useState("");
  const request = useRef(0);

  const fetchCatalogue = useCallback(async () => {
    const n = ++request.current;
    let next: NonNullable<typeof catalogue>;
    try {
      next = { listings: (await Plugins.Catalogue()) ?? [] };
    } catch (e) {
      next = { error: errMsg(e) };
    }
    // A later listing replaces this one.
    if (n === request.current) setCatalogue(next);
  }, []);

  useEffect(() => void fetchCatalogue(), [fetchCatalogue]);

  /** Lists the marketplace's plugins again, saying so meanwhile. */
  const loadCatalogue = () => {
    setCatalogue(null);
    void fetchCatalogue();
  };

  // Installed versions change with what is installed.
  const installed = new Map((list ?? []).filter((p) => !p.builtin).map((p) => [p.id, p.version]));
  // Newer versions the marketplace has of installed plugins.
  const updates = new Map((catalogue?.listings ?? []).filter((l) => l.newer).map((l) => [l.id, l]));
  const listings = catalogue?.listings ?? [];
  const found = listings.filter((l) => matchesSearch(l, search.trim()));

  return (
    <div className="absolute inset-0 overflow-auto bg-app">
      <div className="mx-auto flex max-w-3xl flex-col gap-6 px-8 py-8">
        <header className="flex items-center gap-3">
          <Icon name="puzzle" className="size-6 text-fg-muted" />
          <h1 className="flex-1 text-xl text-fg">Plugins</h1>
          <AutoUpdateSwitch />
          <Button onClick={async () => (await installFromFile()) && loadCatalogue()}>Install from File…</Button>
        </header>

        <section aria-label="Installed">
          <h2 className="mb-2 text-[11px] font-semibold tracking-wide text-fg-muted uppercase">Installed</h2>
          {!list ? (
            <p className="text-fg-muted">Loading…</p>
          ) : (
            <ul className="flex flex-col gap-2">
              {list.map((p) => (
                <InstalledRow key={p.id} plugin={p} update={updates.get(p.id)} onChanged={loadCatalogue} />
              ))}
            </ul>
          )}
        </section>

        <section aria-label="Marketplace">
          <div className="mb-2 flex items-center gap-2">
            <h2 className="flex-1 text-[11px] font-semibold tracking-wide text-fg-muted uppercase">Marketplace</h2>
            {listings.length > 0 && (
              <input
                type="search"
                aria-label="Search the marketplace"
                placeholder="Search"
                className={`${inputClass} max-w-56`}
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                onKeyDown={(e) => e.key === "Escape" && setSearch("")}
                spellCheck={false}
                autoCapitalize="off"
                autoCorrect="off"
              />
            )}
            <Button onClick={loadCatalogue} disabled={!catalogue}>
              Refresh
            </Button>
          </div>
          {!catalogue ? (
            <p className="text-fg-muted">Loading…</p>
          ) : catalogue.error !== undefined ? (
            <div className="flex flex-col items-start gap-2 rounded-md bg-panel-2 p-4 ring-1 ring-line">
              <p className="text-fg">The marketplace at {MARKETPLACE_HOST} is unavailable.</p>
              <p className="text-[12px] text-fg-muted select-text">{catalogue.error}</p>
              <Button onClick={loadCatalogue}>Retry</Button>
            </div>
          ) : listings.length === 0 ? (
            <p className="text-fg-muted">The marketplace has no plugins yet.</p>
          ) : found.length === 0 ? (
            <p className="text-fg-muted">No plugins match “{search.trim()}”.</p>
          ) : (
            <ul className="flex flex-col gap-2">
              {found.map((l) => (
                <ListingRow key={l.id} listing={l} installed={installed.get(l.id) ?? ""} onInstalled={loadCatalogue} />
              ))}
            </ul>
          )}
        </section>
      </div>
    </div>
  );
}

const rowClass = "flex items-start gap-3 rounded-md bg-panel-2 p-3 ring-1 ring-line";

function Details({ name, version, author, description, badge }: { name: string; version: string; author: string; description: string; badge?: string }) {
  return (
    <div className="flex min-w-0 flex-1 flex-col gap-0.5">
      <div className="flex items-baseline gap-2">
        <span className="font-medium text-fg">{name}</span>
        {version && <span className="text-[12px] text-fg-muted">{version}</span>}
        {badge && <span className="rounded bg-hover px-1.5 text-[11px] text-fg-muted">{badge}</span>}
      </div>
      {author && <span className="text-[12px] text-fg-muted">{author}</span>}
      {description && <p className="text-[12px] text-fg">{description}</p>}
    </div>
  );
}

function InstalledRow({ plugin: p, update, onChanged }: { plugin: Plugin; update?: PluginListing; onChanged: () => void }) {
  const loadError = usePlugins((s) => s.errors[p.id]);
  const [busy, setBusy] = useState(false);
  const error = p.error || loadError;

  const setEnabled = async (on: boolean) => {
    setBusy(true);
    try {
      await Plugins.SetEnabled(p.id, on);
      await syncPlugins();
    } catch (e) {
      toast(`Cannot ${on ? "enable" : "disable"} ${p.name}: ${errMsg(e)}`, true);
    }
    setBusy(false);
  };

  const uninstall = async () => {
    const choice = await confirmDialog(`Uninstall ${p.name}?`, `${p.name} is removed from Matrix in every window.`, [
      { id: "uninstall", label: "Uninstall", danger: true },
      { id: "cancel", label: "Cancel", primary: true },
    ]);
    if (choice !== "uninstall") return;
    setBusy(true);
    try {
      await Plugins.Uninstall(p.id);
      toast(`Uninstalled ${p.name}.`);
      await syncPlugins();
      onChanged();
    } catch (e) {
      toast(`Cannot uninstall ${p.name}: ${errMsg(e)}`, true);
      setBusy(false);
    }
  };

  return (
    <li className={rowClass}>
      <div className="flex min-w-0 flex-1 flex-col gap-1">
        <Details name={p.name} version={p.version} author={p.author} description={p.description} badge={p.builtin ? "Built-in" : undefined} />
        {error && <p className="text-[12px] text-danger select-text">{error}</p>}
      </div>
      <div className="flex shrink-0 items-center gap-2">
        {update && (
          <Button
            onClick={async () => {
              setBusy(true);
              const done = await installListing(update, p.version);
              setBusy(false);
              if (done) onChanged();
            }}
            disabled={busy}
          >
            Update to {update.version}
          </Button>
        )}
        {!p.builtin && (
          <Button variant="secondary" onClick={() => void uninstall()} disabled={busy}>
            Uninstall
          </Button>
        )}
        <label className="flex items-center gap-1.5 text-[12px] text-fg-muted select-none">
          <input
            type="checkbox"
            role="switch"
            aria-label={`Enable ${p.name}`}
            checked={p.enabled}
            disabled={busy}
            onChange={(e) => void setEnabled(e.target.checked)}
          />
          {p.enabled ? "Enabled" : "Disabled"}
        </label>
      </div>
    </li>
  );
}

function ListingRow({ listing: l, installed, onInstalled }: { listing: PluginListing; installed: string; onInstalled: () => void }) {
  const [busy, setBusy] = useState(false);
  // Installed, and the marketplace has nothing newer.
  const current = installed !== "" && !l.newer;

  const install = async () => {
    setBusy(true);
    const done = await installListing(l, installed);
    setBusy(false);
    if (done) onInstalled();
  };

  return (
    <li className={rowClass}>
      <Details name={l.name} version={l.version} author={l.author} description={l.description} />
      <Button variant={current ? "secondary" : "primary"} onClick={() => void install()} disabled={busy || current}>
        {current ? "Installed" : l.newer ? "Update" : "Install"}
      </Button>
    </li>
  );
}
