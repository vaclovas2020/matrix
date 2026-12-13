import { useCallback, useEffect, useMemo, useState, type MouseEvent } from "react";
import { Browser } from "@wailsio/runtime";
import { errMsg, type Release } from "../api";
import { REPO_URL } from "../about";
import { compareVersions, loadReleases } from "../changelog";
import { renderMarkdown } from "../markdown";
import { useApp } from "../store";
import { Button } from "./ui";

const formatDate = (iso: string) => {
  const d = new Date(iso);
  return isNaN(d.getTime()) ? "" : d.toLocaleDateString(undefined, { year: "numeric", month: "long", day: "numeric" });
};

/** Links in release notes go to GitHub, in the browser; the window stays with the app. */
function follow(e: MouseEvent) {
  const a = (e.target as Element).closest("a");
  if (!a) return;
  e.preventDefault();
  const href = a.getAttribute("href") ?? "";
  if (/^https?:/i.test(href)) void Browser.OpenURL(href);
}

/** The release notes of the latest releases, marking this version and those new since the last update. */
export function ChangelogView() {
  const [state, setState] = useState<{ releases?: Release[]; error?: string }>({});

  const load = useCallback(
    () =>
      loadReleases().then(
        (releases) => setState({ releases }),
        (e: unknown) => setState({ error: errMsg(e) }),
      ),
    [],
  );
  useEffect(() => {
    void load();
  }, [load]);

  const releasesURL = `${REPO_URL}/releases`;
  return (
    <div className="absolute inset-0 overflow-auto bg-app" onClick={follow} onAuxClick={(e) => e.preventDefault()}>
      <div className="mx-auto flex max-w-[860px] flex-col gap-6 px-10 py-8">
        <h1 className="text-2xl font-semibold">Release Notes</h1>
        {state.error !== undefined ? (
          <div className="flex flex-col items-start gap-3">
            <p className="text-fg-muted select-text">Couldn’t load the release notes: {state.error}</p>
            <div className="flex items-center gap-4">
              <Button
                onClick={() => {
                  setState({});
                  void load();
                }}
              >
                Try Again
              </Button>
              <a href={releasesURL} className="text-accent hover:underline">
                Open on GitHub
              </a>
            </div>
          </div>
        ) : !state.releases ? (
          <p className="text-fg-muted">Loading…</p>
        ) : state.releases.length === 0 ? (
          <p className="text-fg-muted">No releases yet.</p>
        ) : (
          state.releases.map((r) => <ReleaseNotes key={r.version} release={r} />)
        )}
      </div>
    </div>
  );
}

function ReleaseNotes({ release }: { release: Release }) {
  const current = useApp((s) => s.update.version);
  const since = useApp((s) => s.changelogSince);
  const html = useMemo(() => renderMarkdown(release.notes, "/", null, () => ""), [release.notes]);
  const isNew = !!since && compareVersions(release.version, since) > 0 && (!current || compareVersions(release.version, current) <= 0);
  const badge = release.version === current ? "This version" : isNew ? "New" : null;
  return (
    <section className="flex flex-col gap-2 border-b border-line pb-6 last:border-0">
      <header className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
        <h2 className="text-lg font-semibold">
          <a href={release.url} className="hover:underline">
            {release.name || `Matrix ${release.version}`}
          </a>
        </h2>
        <span className="text-[12px] text-fg-muted">{formatDate(release.date)}</span>
        {badge && <span className="rounded bg-accent px-1.5 py-px text-[11px] font-medium text-white">{badge}</span>}
      </header>
      <article className="markdown select-text" dangerouslySetInnerHTML={{ __html: html }} />
    </section>
  );
}
