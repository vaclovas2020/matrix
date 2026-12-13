// Release notes: a tab of the main area that Matrix › Release Notes… opens, and that opens by
// itself on the first start after Matrix was updated.
import { Events } from "@wailsio/runtime";
import { Updates, type Release } from "./api";
import { CHANGELOG_KEY, openPage, useApp } from "./store";

/** Where the version that last ran on this Mac is kept. */
export const LAST_VERSION_KEY = "matrix.lastVersion";

const releaseVersion = /^\d+\.\d+\.\d+$/;

/** Compares two versions like "1.10.0" and "1.9.2": below zero if a is older. */
export function compareVersions(a: string, b: string): number {
  const pa = a.split(".").map(Number);
  const pb = b.split(".").map(Number);
  for (let i = 0; i < 3; i++) if ((pa[i] || 0) !== (pb[i] || 0)) return (pa[i] || 0) - (pb[i] || 0);
  return 0;
}

let releases: Promise<Release[]> | null = null;

/** The latest releases, newest first. Read once; asked again after a failure. */
export function loadReleases(): Promise<Release[]> {
  releases ??= Updates.Releases().then(
    (r) => r ?? [],
    (e: unknown) => {
      releases = null;
      throw e;
    },
  );
  return releases;
}

/**
 * Opens the release notes on the first start of a newer version than last ran here. Fresh
 * installs and development builds aren't greeted.
 */
export function greetNewVersion(version: string) {
  if (!releaseVersion.test(version)) return;
  const last = localStorage.getItem(LAST_VERSION_KEY);
  if (last === version) return;
  localStorage.setItem(LAST_VERSION_KEY, version);
  // Before 1.3.0 no version was kept: Matrix ran before if it kept workspaces.
  const updated = last ? releaseVersion.test(last) && compareVersions(version, last) > 0 : localStorage.getItem("matrix.recent") !== null;
  if (!updated) return;
  useApp.setState({ changelogSince: last });
  openPage(CHANGELOG_KEY);
}

Events.On("menu:release-notes", () => openPage(CHANGELOG_KEY));
