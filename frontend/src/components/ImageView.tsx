import { useState } from "react";
import { formatSize, imageURL } from "../api";
import { useApp, type OpenFile } from "../store";

/** An image file, fitted to the tab or at its actual size. */
export function ImageView({ file }: { file: OpenFile }) {
  const conn = useApp((s) => s.conn);
  const [actual, setActual] = useState(false);
  // Of the image last loaded, or that failed: they're about another image once the URL changes.
  const [loaded, setLoaded] = useState<{ src: string; width: number; height: number } | null>(null);
  const [failed, setFailed] = useState<string | null>(null);

  if (!conn) return <Message>Reconnect to show this image.</Message>;
  const src = imageURL(conn.id, file.path, file.mtime);
  if (failed === src) return <Message>This image can’t be shown.</Message>;
  const shown = loaded?.src === src ? loaded : null;

  const img = (
    <img
      src={src}
      alt={file.name}
      draggable={false}
      onLoad={(e) => setLoaded({ src, width: e.currentTarget.naturalWidth, height: e.currentTarget.naturalHeight })}
      onError={() => setFailed(src)}
      onClick={() => setActual(!actual)}
      className={`checkerboard ${actual ? "max-w-none cursor-zoom-out" : "absolute inset-0 m-auto max-h-full max-w-full cursor-zoom-in"}`}
    />
  );

  return (
    <div className="absolute inset-0 flex flex-col bg-app">
      <div className={`min-h-0 flex-1 ${actual ? "overflow-auto p-4" : "relative m-4"}`}>{img}</div>
      <div className="flex h-6 shrink-0 items-center gap-3 border-t border-line px-3 text-[11px] text-fg-muted">
        {shown && (
          <span>
            {shown.width} × {shown.height}
          </span>
        )}
        {file.image && <span>{formatSize(file.image.size)}</span>}
        <span className="ml-auto">{actual ? "Actual size · click to fit" : "Click for actual size"}</span>
      </div>
    </div>
  );
}

function Message({ children }: { children: string }) {
  return <div className="absolute inset-0 grid place-items-center bg-app text-fg-muted">{children}</div>;
}
