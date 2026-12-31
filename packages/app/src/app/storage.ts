import { Storage } from "nsh";

/** Every NSH Storage key the shell owns. A saved side panel record that can't be read is dropped whole (panels/side-panel-store.ts). */
export const STORAGE_KEYS = {
  panelState: "@hoorse:app/panel-state",
  lastRoute: "@hoorse:app/last-route",
  sidePanel: "@hoorse:app/side-panel",
  deviceSettings: "@hoorse:app/device-settings",
  sidebarCalloutDismissals: "@hoorse:sidebar-callout-dismissals",
  lastSessionSelection: "hoorse:last-session-selection",
} as const;

export async function readJson(key: string): Promise<unknown> {
  try {
    const raw = await Storage.getItem(key);
    return raw ? (JSON.parse(raw) as unknown) : null;
  } catch {
    return null;
  }
}

/**
 * Saves `value` under `key`. It is serialized now, so a later change to the object does not reach this
 * save. NSH runs one key's saves in the order they were made. A refused save is dropped (the next change
 * saves again).
 */
export async function writeJson(key: string, value: unknown): Promise<void> {
  try {
    await Storage.setItem(key, JSON.stringify(value));
  } catch {
    // Quota or a refused value: keep the in-memory state.
  }
}

/** Removes a key; a refused removal is dropped (the next save writes over it). */
export async function removeJson(key: string): Promise<void> {
  try {
    await Storage.removeItem(key);
  } catch {
    // The next save writes over it.
  }
}