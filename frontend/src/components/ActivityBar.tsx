import { Application } from "@wailsio/runtime";
import { useEffect, useState } from "react";
import { shownView, useContributions } from "../plugins/registry";
import { ABOUT_KEY, CHANGELOG_KEY, MCP_KEY, PLUGINS_KEY, openPage, pageKey, pageTitle, selectSidebarView, toggleSidebar, useApp, type Page } from "../store";
import { checkForUpdates } from "../updates";
import { Icon, type IconSpec } from "./ui";

/** The app's pages that have a button of their own; those of plugins come before them. */
const pageButtons: { page: Page; icon: IconSpec }[] = [
  { page: MCP_KEY, icon: "wrench" },
  { page: PLUGINS_KEY, icon: "puzzle" },
];

/** The views that are always there; plugins add theirs after them. */
const coreViews: { id: string; icon: IconSpec; title: string }[] = [
  { id: "files", icon: "folder", title: "Files" },
  { id: "git", icon: "branch", title: "Git" },
];

/**
 * The items of the Matrix menu in the menu bar, for the menu at the bottom of the bar.
 * null is a separator. Quitting asks about unsaved files, as ⌘Q does.
 */
const appItems = (updateReady: boolean): ({ label: string; run: () => unknown } | null)[] => [
  { label: "About Matrix", run: () => openPage(ABOUT_KEY) },
  { label: "Release Notes…", run: () => openPage(CHANGELOG_KEY) },
  { label: "Plugins…", run: () => openPage(PLUGINS_KEY) },
  // Restarts into an update that is ready, once the user agrees.
  { label: updateReady ? "Restart to Update…" : "Check for Updates…", run: () => checkForUpdates() },
  null,
  { label: "Quit Matrix", run: () => Application.Quit() },
];

/**
 * Icon menu at the left edge: picks what the sidebar shows, hides it, opens the pages of
 * plugins that ask for a button, the MCP Tools and Plugins pages, and the Matrix menu.
 */
export function ActivityBar() {
  const pluginViews = useContributions((s) => s.sidebarViews);
  const pluginPages = useContributions((s) => s.pages)
    .filter((p) => p.activityBar)
    .map((p) => ({ page: pageKey(p.id), icon: p.icon ?? "fileInfo" }));
  const view = shownView(
    useApp((s) => s.sidebarView),
    pluginViews,
  );
  const open = useApp((s) => s.sidebarOpen);
  const shown = useApp((s) => s.active);
  const button = "relative grid h-11 w-full place-items-center hover:text-fg";
  return (
    <nav className="flex w-11 shrink-0 flex-col border-r border-line bg-panel-2">
      {[...coreViews, ...pluginViews].map((v) => {
        const active = open && v.id === view;
        return (
          <button
            key={v.id}
            type="button"
            title={v.title}
            aria-label={v.title}
            aria-pressed={active}
            onClick={() => selectSidebarView(v.id)}
            className={`${button} ${active ? "text-fg" : "text-fg-muted"}`}
          >
            {active && <span className="absolute inset-y-0 left-0 w-0.5 bg-status" />}
            <Icon name={v.icon} className="size-5.5" />
          </button>
        );
      })}
      <span className="flex-1" />
      <button
        type="button"
        title={`${open ? "Hide" : "Show"} sidebar (⌘B)`}
        aria-label={`${open ? "Hide" : "Show"} sidebar`}
        onClick={() => toggleSidebar()}
        className={`${button} text-fg-muted`}
      >
        <Icon name="sidebar" className="size-5" />
      </button>
      {[...pluginPages, ...pageButtons].map(({ page, icon }) => (
        <button
          key={page}
          type="button"
          title={pageTitle(page)}
          aria-label={pageTitle(page)}
          aria-current={shown === page ? "page" : undefined}
          onClick={() => openPage(page)}
          className={`${button} ${shown === page ? "text-fg" : "text-fg-muted"}`}
        >
          <Icon name={icon} className="size-5" />
        </button>
      ))}
      <AppMenu button={button} />
    </nav>
  );
}

/** The menu button, and the Matrix menu it opens to its right. */
function AppMenu({ button }: { button: string }) {
  const [open, setOpen] = useState(false);
  const updateReady = useApp((s) => !!s.update.ready);
  useEffect(() => {
    if (!open) return;
    const close = () => setOpen(false);
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && close();
    window.addEventListener("keydown", onKey);
    window.addEventListener("blur", close);
    return () => {
      window.removeEventListener("keydown", onKey);
      window.removeEventListener("blur", close);
    };
  }, [open]);

  return (
    <div className="relative">
      <button
        type="button"
        title="Menu"
        aria-label="Menu"
        aria-haspopup="menu"
        aria-expanded={open}
        onClick={() => setOpen((o) => !o)}
        className={`${button} ${open ? "text-fg" : "text-fg-muted"}`}
      >
        <Icon name="menu" className="size-5" />
      </button>
      {open && (
        <>
          <div className="fixed inset-0 z-40" onClick={() => setOpen(false)} />
          <ul
            role="menu"
            aria-label="Matrix"
            className="absolute bottom-1 left-full z-50 ml-1 min-w-48 rounded-md bg-panel-2 py-1 text-[13px] text-fg shadow-xl ring-1 ring-line"
          >
            {appItems(updateReady).map((item, i) =>
              item ? (
                <li key={item.label} role="none">
                  <button
                    type="button"
                    role="menuitem"
                    className="w-full px-3 py-1 text-left hover:bg-accent hover:text-white"
                    onClick={() => {
                      setOpen(false);
                      void item.run();
                    }}
                  >
                    {item.label}
                  </button>
                </li>
              ) : (
                <li key={`sep${i}`} role="separator" className="my-1 h-px bg-line" />
              ),
            )}
          </ul>
        </>
      )}
    </div>
  );
}
