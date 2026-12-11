import { useSyncExternalStore } from "react";
import type { ITheme } from "@xterm/xterm";

const query = window.matchMedia("(prefers-color-scheme: dark)");

function subscribe(cb: () => void) {
  query.addEventListener("change", cb);
  return () => query.removeEventListener("change", cb);
}

export function isDark(): boolean {
  return query.matches;
}

/** Tracks the OS light/dark appearance. */
export function useSystemDark(): boolean {
  return useSyncExternalStore(subscribe, isDark);
}

export const monacoTheme = (dark: boolean) => (dark ? "vs-dark" : "vs");

export const darkTerminalTheme: ITheme = {
  background: "#1e1e1e",
  foreground: "#cccccc",
  cursor: "#aeafad",
  selectionBackground: "#264f78",
  black: "#000000",
  red: "#cd3131",
  green: "#0dbc79",
  yellow: "#e5e510",
  blue: "#2472c8",
  magenta: "#bc3fbc",
  cyan: "#11a8cd",
  white: "#e5e5e5",
  brightBlack: "#666666",
  brightRed: "#f14c4c",
  brightGreen: "#23d18b",
  brightYellow: "#f5f543",
  brightBlue: "#3b8eea",
  brightMagenta: "#d670d6",
  brightCyan: "#29b8db",
  brightWhite: "#e5e5e5",
};

export const lightTerminalTheme: ITheme = {
  background: "#ffffff",
  foreground: "#3b3b3b",
  cursor: "#000000",
  selectionBackground: "#add6ff",
  black: "#000000",
  red: "#cd3131",
  green: "#107c10",
  yellow: "#949800",
  blue: "#0451a5",
  magenta: "#bc05bc",
  cyan: "#0598bc",
  white: "#555555",
  brightBlack: "#666666",
  brightRed: "#cd3131",
  brightGreen: "#14ce14",
  brightYellow: "#b5ba00",
  brightBlue: "#0451a5",
  brightMagenta: "#bc05bc",
  brightCyan: "#0598bc",
  brightWhite: "#a5a5a5",
};

export const terminalTheme = (dark: boolean) => (dark ? darkTerminalTheme : lightTerminalTheme);
