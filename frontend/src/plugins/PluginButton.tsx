import { Icon } from "../components/ui";
import { useWorkspace } from "./api";
import { labelText, type ButtonContribution } from "./registry";

/**
 * A button a plugin added, e.g. to the status bar. plainIcon leaves out the icon's own colour,
 * where the bar has one.
 */
export function PluginButton({ item, className, iconClass, plainIcon }: { item: ButtonContribution; className: string; iconClass: string; plainIcon?: boolean }) {
  const ws = useWorkspace();
  return (
    <button type="button" className={className} title={labelText(item.title, ws) || undefined} onClick={() => void item.run()}>
      {item.icon && <Icon name={item.icon} className={`${iconClass} ${plainIcon ? "" : (item.iconClass ?? "")}`} />}
      {item.label}
    </button>
  );
}
