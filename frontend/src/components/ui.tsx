import type { ButtonHTMLAttributes, ReactNode, SVGProps } from "react";

const paths = {
  chevronRight: "M6 4l4 4-4 4",
  chevronDown: "M4 6l4 4 4-4",
  close: "M4 4l8 8M12 4l-8 8",
  plus: "M8 3v10M3 8h10",
  refresh: "M13 8a5 5 0 1 1-1.5-3.6M13 2.5v2.5h-2.5",
  folder: "M2 4.5A1.5 1.5 0 0 1 3.5 3h3l1.5 1.5h4.5A1.5 1.5 0 0 1 14 6v5.5a1.5 1.5 0 0 1-1.5 1.5h-9A1.5 1.5 0 0 1 2 11.5z",
  file: "M4 2h5l3 3v9H4zM9 2v3h3",
  terminal: "M2.5 3h11v10h-11zM5 6.5l2 1.5-2 1.5M8.5 10.5H11",
  server: "M3 3h10v4H3zM3 9h10v4H3zM5 5h.01M5 11h.01",
  sparkle: "M8 2l1.4 3.6L13 7l-3.6 1.4L8 12l-1.4-3.6L3 7l3.6-1.4z",
  plug: "M6 2v3M10 2v3M4.5 5h7v2.5a3.5 3.5 0 0 1-7 0zM8 11v3",
  collapse: "M3 6h10M3 10h6",
  moveUp: "M8 13V3.5M4 7.5l4-4 4 4",
  moveDown: "M8 3v9.5M4 8.5l4 4 4-4",
  minus: "M3 8h10",
  push: "M8 10.5v-8M4.5 6L8 2.5 11.5 6M3 13.5h10",
  pull: "M8 2.5v8M4.5 7l3.5 3.5L11.5 7M3 13.5h10",
  branch:
    "M6.5 3.5a1.5 1.5 0 1 1-3 0a1.5 1.5 0 0 1 3 0zM6.5 12.5a1.5 1.5 0 1 1-3 0a1.5 1.5 0 0 1 3 0zM12.5 5a1.5 1.5 0 1 1-3 0a1.5 1.5 0 0 1 3 0zM5 5v6M11 6.5c0 2.5-3 2.5-6 3.5",
  tag: "M2.5 2.5h5.5l5.5 5.5-5.5 5.5-5.5-5.5zM5.5 5.5h.01",
  sidebar: "M2.5 3h11v10h-11zM6.5 3v10",
  menu: "M2.5 4h11M2.5 8h11M2.5 12h11",
  trash: "M3 4.5h10M6.5 4.5V3h3v1.5M4.5 4.5l.5 9h6l.5-9",
  diff: "M5 2.5v5M2.5 5h5M8.5 12.5h5M12 2.5l-8 11",
  save: "M3 2.5h8l2.5 2.5v8.5h-11zM5 2.5v3.5h5V2.5M5 13.5V9.5h6v4",
  wrench:
    "M9.8 4.2a.67.67 0 0 0 0 .93l1.07 1.07a.67.67 0 0 0 .93 0l2.51-2.51a4 4 0 0 1-5.29 5.29l-4.61 4.61a1.41 1.41 0 0 1-2-2l4.61-4.61a4 4 0 0 1 5.29-5.29z",
  puzzle: "M2.5 5h3a1.5 1.5 0 1 1 3 0h3v3a1.5 1.5 0 1 1 0 3v2.5h-9v-3a1.5 1.5 0 1 0 0-3z",
  cpu: "M4.5 4.5h7v7h-7zM6.5 2.5v2M9.5 2.5v2M6.5 11.5v2M9.5 11.5v2M2.5 6.5h2M2.5 9.5h2M11.5 6.5h2M11.5 9.5h2",
  memory: "M1.5 4.5h13v6h-13zM4.5 6.5v2M8 6.5v2M11.5 6.5v2M3.5 10.5v2M6.5 10.5v2M9.5 10.5v2M12.5 10.5v2",
  // Kinds of files, for the file tree.
  fileCode: "M5 4.5L1.5 8 5 11.5M11 4.5L14.5 8 11 11.5M9.25 3L6.75 13",
  fileData:
    "M6 2.5h-.5A1.5 1.5 0 0 0 4 4v2.5L2.5 8 4 9.5V12a1.5 1.5 0 0 0 1.5 1.5H6M10 2.5h.5A1.5 1.5 0 0 1 12 4v2.5L13.5 8 12 9.5V12a1.5 1.5 0 0 1-1.5 1.5H10",
  fileMarkdown: "M1.5 4h13v8h-13zM3.75 10V6l1.75 2 1.75-2v4M11 6v4M9.5 8.5L11 10l1.5-1.5",
  fileImage: "M2 3h12v10H2zM2 11l3.5-3.5 3 3 2-2L14 12M10.5 5.75h.01",
  fileText: "M4 2h5l3 3v9H4zM9 2v3h3M6 8h4M6 10.5h4",
  fileLock: "M3.5 7.5h9v6h-9zM5.5 7.5V5.5a2.5 2.5 0 0 1 5 0v2M8 10v1.5",
  fileArchive: "M2.5 3h11v3h-11zM3.5 6v7.5h9V6M6.5 8.5h3",
  fileDatabase:
    "M3 4c0-.8 2.2-1.5 5-1.5s5 .7 5 1.5-2.2 1.5-5 1.5S3 4.8 3 4zM3 4v8c0 .8 2.2 1.5 5 1.5s5-.7 5-1.5V4M3 8c0 .8 2.2 1.5 5 1.5S13 8.8 13 8",
  fileSettings: "M2.5 4.5h11M2.5 8h11M2.5 11.5h11M5.5 3v3M10.5 6.5v3M7 10v3",
  fileStyle: "M6.5 2.5l-1.5 11M11 2.5l-1.5 11M3 6h10.5M2.5 10H13",
  fileKey: "M10 2.5a3.5 3.5 0 1 1-1.4 6.7L4 13.5H2.5V12l4.6-4.6A3.5 3.5 0 0 1 10 2.5zM10.75 5.25h.01",
  fileMedia: "M2 3h12v10H2zM6.5 5.5v5l4-2.5z",
  fileFont: "M3.5 13L8 3l4.5 10M5.3 9.5h5.4",
  fileInfo: "M8 2a6 6 0 1 0 0 12A6 6 0 0 0 8 2zM8 7.25v4M8 4.75h.01",
} as const;

export type IconName = keyof typeof paths;

/** A built-in icon's name, or the d of an SVG path in a 16×16 box (as plugins give icons). */
export type IconSpec = IconName | (string & {});

const iconPath = (name: IconSpec) => (name in paths ? paths[name as IconName] : name);

export function Icon({ name, className = "size-4", ...rest }: { name: IconSpec } & SVGProps<SVGSVGElement>) {
  return (
    <svg
      viewBox="0 0 16 16"
      fill="none"
      stroke="currentColor"
      strokeWidth={1.3}
      strokeLinecap="round"
      strokeLinejoin="round"
      className={`shrink-0 ${className}`}
      {...rest}
    >
      <path d={iconPath(name)} />
    </svg>
  );
}

export function IconButton({
  icon,
  title,
  className = "",
  ...rest
}: { icon: IconSpec; title: string } & ButtonHTMLAttributes<HTMLButtonElement>) {
  return (
    <button
      type="button"
      title={title}
      aria-label={title}
      className={`no-drag grid size-6 place-items-center rounded text-fg-muted hover:bg-hover hover:text-fg disabled:opacity-40 ${className}`}
      {...rest}
    >
      <Icon name={icon} />
    </button>
  );
}

export function Button({
  variant = "secondary",
  className = "",
  children,
  ...rest
}: { variant?: "primary" | "secondary" | "danger"; children: ReactNode } & ButtonHTMLAttributes<HTMLButtonElement>) {
  const styles = {
    primary: "bg-accent text-white hover:bg-accent-hover",
    secondary: "bg-panel-2 text-fg ring-1 ring-line hover:bg-hover",
    danger: "bg-danger text-white hover:opacity-90",
  }[variant];
  return (
    <button
      type="button"
      className={`no-drag rounded px-3 py-1 text-[13px] font-medium disabled:opacity-50 ${styles} ${className}`}
      {...rest}
    >
      {children}
    </button>
  );
}

export const inputClass =
  "w-full rounded bg-app px-2 py-1 text-[13px] text-fg ring-1 ring-line outline-none placeholder:text-fg-muted focus:ring-accent";

export function SectionHeader({ children, actions }: { children: ReactNode; actions?: ReactNode }) {
  return (
    <div className="flex h-8 items-center justify-between px-3 text-[11px] font-semibold tracking-wide text-fg-muted uppercase">
      <span className="truncate">{children}</span>
      {actions && <div className="flex items-center gap-0.5">{actions}</div>}
    </div>
  );
}
