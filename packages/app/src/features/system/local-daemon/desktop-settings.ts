// `desktop-settings.json` in the app's data folder, through the nshm's file calls (files.ts).
//
// ArkType builds no schema at run time here (only the precompiled protocol validators), so the
// document is read by hand with the schemas' rules: each value falls back alone, each
// object falls back whole when it isn't an object (arrays included), keys this build doesn't know
// stay at every level (`"+": "ignore"`), and the version reads as 1.
//
// `notifications.playSound` is kept here, and nothing in Hoorse nsh reads it: its
// notification sound is Settings › Notifications' own (Storage `@hoorse:system/notifications`).
import type { DesktopSettings, DesktopSettingsPatch } from "@hoorse/protocol/desktop-bridge";
import { isRecord } from "@hoorse/protocol/guards";
import { join } from "path";
import { tempPathFor, type DaemonFiles } from "./files";

export interface DesktopSettingsStore {
  get(): Promise<DesktopSettings>;
  patch(patch: unknown): Promise<DesktopSettings>;
}
export const DEFAULT_DESKTOP_SETTINGS: DesktopSettings = {
  notifications: { playSound: true },
  daemon: { runWhileOpen: false },
};
const DESKTOP_SETTINGS_FILENAME = "desktop-settings.json";
// Upstream builds wrote other keys under `daemon` (manageBuiltInDaemon, keepRunningAfterQuit);
// they stay in the file and mean nothing here.
interface StoredDesktopSettings {
  [key: string]: unknown;
  notifications: { [key: string]: unknown; playSound: boolean };
  daemon: { [key: string]: unknown; runWhileOpen: boolean };
}
interface PersistedDesktopSettingsDocument {
  [key: string]: unknown;
  version: 1;
  settings: StoredDesktopSettings;
}

/** An object that isn't an array (the schemas' `.narrow`). */
function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * The document with the schemas' rules: a level that isn't an object reads as an empty one, `playSound` falls
 * back to true and `runWhileOpen` to the runtime default (which differs by build), and other keys stay in place.
 */
function readDocument(value: unknown, runWhileOpen: boolean): PersistedDesktopSettingsDocument {
  const plain = (candidate: unknown): Record<string, unknown> => (isPlainObject(candidate) ? candidate : {});
  const document = plain(value);
  const settings = plain(document.settings);
  const notifications = plain(settings.notifications);
  const daemon = plain(settings.daemon);
  return {
    ...document,
    // The version reads as 1, whatever the file holds.
    version: 1,
    settings: {
      ...settings,
      notifications: { ...notifications, playSound: typeof notifications.playSound === "boolean" ? notifications.playSound : true },
      daemon: { ...daemon, runWhileOpen: typeof daemon.runWhileOpen === "boolean" ? daemon.runWhileOpen : runWhileOpen },
    },
  };
}
function buildDefaultSettings(runWhileOpen: boolean): StoredDesktopSettings {
  return {
    notifications: { ...DEFAULT_DESKTOP_SETTINGS.notifications },
    daemon: { runWhileOpen },
  };
}
function buildDefaultDocument(runWhileOpen: boolean): PersistedDesktopSettingsDocument {
  return { version: 1, settings: buildDefaultSettings(runWhileOpen) };
}
function toDesktopSettings(stored: StoredDesktopSettings): DesktopSettings {
  return {
    notifications: { playSound: stored.notifications.playSound },
    daemon: { runWhileOpen: stored.daemon.runWhileOpen },
  };
}
function coerceDesktopSettingsPatch(input: unknown): DesktopSettingsPatch {
  if (!isRecord(input)) return {};
  const patch: DesktopSettingsPatch = {};
  if (isRecord(input.notifications) && typeof input.notifications.playSound === "boolean")
    patch.notifications = { playSound: input.notifications.playSound };
  if (isRecord(input.daemon) && typeof input.daemon.runWhileOpen === "boolean")
    patch.daemon = { runWhileOpen: input.daemon.runWhileOpen };
  return patch;
}
function mergeDesktopSettings(
  current: StoredDesktopSettings,
  patch: DesktopSettingsPatch,
): StoredDesktopSettings {
  return {
    ...current,
    notifications: { ...current.notifications, ...patch.notifications },
    daemon: { ...current.daemon, ...patch.daemon },
  };
}

export function createDesktopSettingsStore({
  userDataPath,
  files,
  runWhileOpenDefault = DEFAULT_DESKTOP_SETTINGS.daemon.runWhileOpen,
}: {
  userDataPath: string;
  files: DaemonFiles;
  /** The beta runs its own daemon unless the user turns it off. */
  runWhileOpenDefault?: boolean;
}): DesktopSettingsStore {
  const filePath = join(userDataPath, DESKTOP_SETTINGS_FILENAME);
  let cachedDocument: PersistedDesktopSettingsDocument | null = null;
  let pending: Promise<unknown> = Promise.resolve();

  function enqueue<T>(operation: () => Promise<T>): Promise<T> {
    const result = pending.then(operation, operation);
    pending = result;
    return result;
  }

  async function persistDocument(document: PersistedDesktopSettingsDocument): Promise<void> {
    await files.makeDir(userDataPath);
    const tempFilePath = tempPathFor(filePath);
    await files.writeTextFile(tempFilePath, `${JSON.stringify(document, null, 2)}\n`);
    await files.rename(tempFilePath, filePath);
    cachedDocument = document;
  }

  async function loadDocument(): Promise<PersistedDesktopSettingsDocument> {
    if (cachedDocument) {
      return cachedDocument;
    }

    const raw = await files.readTextFile(filePath);
    if (raw === null) {
      const document = buildDefaultDocument(runWhileOpenDefault);
      await persistDocument(document);
      return document;
    }
    const document = readDocument(JSON.parse(raw), runWhileOpenDefault);
    cachedDocument = document;
    return document;
  }

  return {
    get(): Promise<DesktopSettings> {
      return enqueue(async () => {
        const document = await loadDocument();
        return toDesktopSettings(document.settings);
      });
    },

    patch(patch: unknown): Promise<DesktopSettings> {
      return enqueue(async () => {
        const current = await loadDocument();
        const coercedPatch = coerceDesktopSettingsPatch(patch);
        const next = mergeDesktopSettings(current.settings, coercedPatch);
        await persistDocument({ ...current, settings: next });
        return toDesktopSettings(next);
      });
    },
  };
}
