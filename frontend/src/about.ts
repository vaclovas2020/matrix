// About Matrix: a tab of the main area that Matrix › About Matrix opens, with the running
// version and what the build was made with.
import { Events } from "@wailsio/runtime";
import { About, type AboutInfo } from "./api";
import { ABOUT_KEY, openPage } from "./store";

export const REPO_URL = "https://github.com/vaclovas2020/matrix";

let info: Promise<AboutInfo | null> | null = null;

/** What the running build is. Read once; null if the backend can't tell, and asked again next time. */
export function aboutInfo(): Promise<AboutInfo | null> {
  info ??= About.Info().catch(() => {
    info = null;
    return null;
  });
  return info;
}

/** e.g. "1.3.0", or "1.3.0 (dev)" for a development build. */
export const versionLabel = (i: AboutInfo) => [i.version, i.build && (i.version ? `(${i.build})` : i.build)].filter(Boolean).join(" ") || "unknown";

/** The build's details as text, to paste into a bug report. */
export const aboutText = (i: AboutInfo) =>
  [`Matrix ${versionLabel(i)}`, i.wails && `Wails ${i.wails}`, `Go ${i.go}`, `${i.os} (${i.arch})`].filter(Boolean).join("\n");

Events.On("menu:about", () => openPage(ABOUT_KEY));
