import { useEffect, useState } from "react";
import { Browser, Clipboard } from "@wailsio/runtime";
import icon from "../../../build/appicon.svg";
import { REPO_URL, aboutInfo, aboutText, versionLabel } from "../about";
import type { AboutInfo } from "../api";
import { CHANGELOG_KEY, openPage, useApp } from "../store";
import { checkForUpdates, restartToUpdate } from "../updates";
import { Button } from "./ui";

/** The About Matrix tab: the version, updates, what the build was made with, and where Matrix lives. */
export function AboutView() {
  const [info, setInfo] = useState<AboutInfo | null>(null);
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    let live = true;
    void aboutInfo().then((i) => live && setInfo(i));
    return () => {
      live = false;
    };
  }, []);

  useEffect(() => {
    if (!copied) return;
    const timer = window.setTimeout(() => setCopied(false), 1500);
    return () => window.clearTimeout(timer);
  }, [copied]);

  const link = (label: string, url: string) => (
    <button type="button" className="text-accent hover:underline" onClick={() => void Browser.OpenURL(url)}>
      {label}
    </button>
  );

  return (
    <div className="absolute inset-0 overflow-auto bg-app">
      <div className="mx-auto flex max-w-md flex-col items-center gap-5 px-6 py-14 text-center">
        <img src={icon} alt="" className="size-28" />
        <div className="flex flex-col gap-1">
          <h1 className="text-2xl font-semibold">Matrix</h1>
          <p className="text-fg-muted select-text">{info ? `Version ${versionLabel(info)}` : " "}</p>
        </div>
        <p>Code editor for local files and remote machines over SSH.</p>
        <Updates />
        {info && (
          <div className="flex flex-col items-center gap-2">
            <dl className="grid grid-cols-[auto_auto] gap-x-4 gap-y-1 text-left text-[12px] select-text">
              {info.wails && (
                <>
                  <dt className="text-right text-fg-muted">Wails</dt>
                  <dd>{info.wails}</dd>
                </>
              )}
              <dt className="text-right text-fg-muted">Go</dt>
              <dd>{info.go}</dd>
              <dt className="text-right text-fg-muted">System</dt>
              <dd>
                {info.os} ({info.arch})
              </dd>
            </dl>
            <Button
              title="Copy the version and system, e.g. for a bug report"
              onClick={() => void Clipboard.SetText(aboutText(info)).then(() => setCopied(true))}
            >
              {copied ? "Copied" : "Copy Details"}
            </Button>
          </div>
        )}
        <div className="flex gap-4 text-[12px]">
          {link("GitHub", REPO_URL)}
          <button type="button" className="text-accent hover:underline" onClick={() => openPage(CHANGELOG_KEY)}>
            Release Notes
          </button>
          {link("License", `${REPO_URL}/blob/main/LICENSE`)}
        </div>
        <p className="text-[11px] text-fg-muted">© 2026 Vaclovas Lapinskis · MIT License</p>
      </div>
    </div>
  );
}

/** Checks for an update, or restarts into one that is ready. */
function Updates() {
  const update = useApp((s) => s.update);
  if (!update.enabled) return <p className="text-[12px] text-fg-muted">Updates are turned off in development builds.</p>;
  if (update.ready)
    return (
      <Button variant="primary" onClick={() => void restartToUpdate()}>
        Restart to Update to {update.ready}
      </Button>
    );
  return (
    <Button disabled={update.busy} onClick={() => void checkForUpdates()}>
      {update.busy ? "Checking for Updates…" : "Check for Updates"}
    </Button>
  );
}
