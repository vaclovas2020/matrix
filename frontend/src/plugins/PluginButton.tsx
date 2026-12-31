import { Icon } from "../components/ui";
import { useWorkspace } from "./api";
import { labelText, type ButtonContribution } from "./registry";

/**
 * A button a plugin added, e.g. to the status bar. plainIcon leaves out the icon's own colour,
 * where the bar has one. labelClass is for a label next to an icon, which can do without it; what
 * the plugin renders itself doesn't get it.
 */
export function PluginButton({
  item,
  className,
  iconClass,
  labelClass,
  plainIcon,
}: {
  item: ButtonContribution;
  className: string;
  iconClass: string;
  labelClass?: string;
  plainIcon?: boolean;
}) {
  const ws = useWorkspace();
  return (
    <button type="button" className={className} title={labelText(item.title, ws) || undefined} onClick={() => void item.run()}>
      {item.icon && <Icon name={item.icon} className={`${iconClass} ${plainIcon ? "" : (item.iconClass ?? "")}`} />}
      {item.render ? item.render() : <span className={item.icon && labelClass}>{item.label}</span>}
    </button>
  );
}
