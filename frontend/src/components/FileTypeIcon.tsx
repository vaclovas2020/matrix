import { fileIcon } from "./fileIcons";
import { Icon } from "./ui";

/** The icon of a file's kind, in its colour: in the file tree, tabs and the Git panel. */
export function FileTypeIcon({ name, small = false, className = "" }: { name: string; small?: boolean; className?: string }) {
  const { icon, color } = fileIcon(name);
  return <Icon name={icon} data-icon={icon} className={`${small ? "size-3.5" : "size-4"} ${color} ${className}`} />;
}
