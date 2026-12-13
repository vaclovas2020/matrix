// Stand-in for @wailsio/runtime (see setup.ts).
import { vi } from "vitest";

type Listener = (ev: { name: string; data: unknown }) => unknown;
const listeners = new Map<string, Set<Listener>>();

export const runtime = {
  Events: {
    On(name: string, cb: Listener) {
      if (!listeners.has(name)) listeners.set(name, new Set());
      listeners.get(name)!.add(cb);
      return () => listeners.get(name)?.delete(cb);
    },
  },
  Clipboard: { SetText: vi.fn<(text: string) => Promise<void>>(async () => {}) },
  Browser: { OpenURL: vi.fn<(url: string) => Promise<void>>(async () => {}) },
  Application: { Quit: vi.fn<() => Promise<void>>(async () => {}) },
  Window: { SetTitle: vi.fn<(title: string) => Promise<void>>(async () => {}) },
  // Used by the generated bindings while they load.
  Create: { Events: {} },
  Call: {},
  CancellablePromise: Promise,
};

/** Delivers an event as if the Go side had sent it. */
export async function emit(name: string, data?: unknown) {
  await Promise.all([...(listeners.get(name) ?? [])].map((cb) => cb({ name, data })));
}
