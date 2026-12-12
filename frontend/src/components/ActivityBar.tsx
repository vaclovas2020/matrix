import { selectSidebarView, toggleSidebar, useApp, type SidebarView } from "../store";
import { Icon, type IconName } from "./ui";

const views: { view: SidebarView; icon: IconName; title: string }[] = [
  { view: "files", icon: "folder", title: "Files" },
  { view: "git", icon: "branch", title: "Git" },
  { view: "claude", icon: "sparkle", title: "Claude" },
];

/** Icon menu at the left edge: picks what the sidebar shows, and hides it. */
export function ActivityBar() {
  const view = useApp((s) => s.sidebarView);
  const open = useApp((s) => s.sidebarOpen);
  const button = "relative grid h-11 w-full place-items-center hover:text-fg";
  return (
    <nav className="flex w-11 shrink-0 flex-col border-r border-line bg-panel-2">
      {views.map((v) => {
        const active = open && v.view === view;
        return (
          <button
            key={v.view}
            type="button"
            title={v.title}
            aria-label={v.title}
            aria-pressed={active}
            onClick={() => selectSidebarView(v.view)}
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
    </nav>
  );
}
