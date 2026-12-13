import { useEffect, useMemo, useState, type MouseEvent } from "react";
import { Browser } from "@wailsio/runtime";
import { imageURL } from "../api";
import * as buffers from "../buffers";
import { linkAction, renderMarkdown } from "../markdown";
import { openFile, useApp } from "../store";

/** A markdown file as it reads, from the text in its editor, so unsaved edits show too. */
export function MarkdownPreview({ path }: { path: string }) {
  const conn = useApp((s) => s.conn);
  const root = useApp((s) => s.root);
  const [text, setText] = useState(() => buffers.get(path)?.model.getValue() ?? "");

  // The text changes when the file changed on disk, or when it's saved under another name.
  useEffect(() => {
    const buf = buffers.get(path);
    if (!buf) return;
    const read = () => setText(buf.model.getValue());
    read();
    const sub = buf.model.onDidChangeContent(read);
    return () => sub.dispose();
  }, [path]);

  const html = useMemo(() => renderMarkdown(text, path, root, (p) => (conn ? imageURL(conn.id, p, 0) : "")), [text, path, root, conn]);

  // Links mustn't take the window away from the app.
  function follow(e: MouseEvent) {
    const a = (e.target as Element).closest("a");
    if (!a) return;
    e.preventDefault();
    const action = linkAction(path, a.getAttribute("href") ?? "", root);
    if (action.kind === "heading") document.getElementById(action.id)?.scrollIntoView({ block: "start" });
    else if (action.kind === "browser") void Browser.OpenURL(action.url);
    else if (action.kind === "file") void openFile(action.path);
  }

  return (
    <div className="absolute inset-0 overflow-auto bg-app" onClick={follow} onAuxClick={(e) => e.preventDefault()}>
      <article className="markdown mx-auto max-w-[860px] px-10 py-8 select-text" dangerouslySetInnerHTML={{ __html: html }} />
    </div>
  );
}
