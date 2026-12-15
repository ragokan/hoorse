// Device settings: the non-appearance keys. The appearance keys live in src/ui/appearance
// (`@hoorse:app-settings`); these are stored apart under STORAGE_KEYS.deviceSettings so the two
// stores never write over each other.
import { batch, signal, Storage } from "nsh";
import { isRecord } from "@hoorse/protocol/guards";
import { readJson, STORAGE_KEYS, writeJson } from "../storage";

/** usage/preferences.ts. `pins` stays as stored; the usage feature validates its entries. */
export interface UsagePreferences {
  displayAs: "used" | "remaining";
  pins: unknown[] | null;
  serverId: string | null;
}
export const DEFAULT_USAGE_PREFERENCES: UsagePreferences = { displayAs: "used", pins: null, serverId: null };

export interface DeviceSettings {
  usage: UsagePreferences;
}

const DEFAULT_DEVICE_SETTINGS: DeviceSettings = {
  usage: DEFAULT_USAGE_PREFERENCES,
};

function oneOf<T extends string>(value: unknown, options: readonly T[], fallback: T): T {
  return typeof value === "string" && (options as readonly string[]).includes(value) ? (value as T) : fallback;
}

function usage(value: unknown): UsagePreferences {
  if (!isRecord(value)) return DEFAULT_USAGE_PREFERENCES;
  return {
    displayAs: oneOf(value.displayAs, ["used", "remaining"] as const, "used"),
    pins: Array.isArray(value.pins) ? value.pins : null,
    serverId: typeof value.serverId === "string" ? value.serverId : null,
  };
}

/** Each key falls back to its default on its own. */
export function parseDeviceSettings(value: unknown): DeviceSettings {
  if (!isRecord(value)) return DEFAULT_DEVICE_SETTINGS;
  return {
    usage: usage(value.usage),
  };
}

const settings = signal<DeviceSettings>(DEFAULT_DEVICE_SETTINGS);
const loaded = signal(false);

/** The device settings (reactive). Defaults until `loadDeviceSettings` resolves. */
export const deviceSettings = (): DeviceSettings => settings();

/** One setting (reactive): `deviceSetting("sendBehavior")`. */
export function deviceSetting<K extends keyof DeviceSettings>(key: K): DeviceSettings[K] {
  return settings()[key];
}

/** Changes settings: applied at once, saved behind. Values are validated as on load. */
export function updateDeviceSettings(
  updates: Partial<DeviceSettings> | ((current: DeviceSettings) => Partial<DeviceSettings>),
): void {
  const current = settings();
  const patch = typeof updates === "function" ? updates(current) : updates;
  const next = parseDeviceSettings({ ...current, ...patch });
  settings.set(next);
  void writeJson(STORAGE_KEYS.deviceSettings, next);
}

let stopSync: (() => void) | null = null;

/** Reads the saved settings and follows other windows' changes. Idempotent. */
export async function loadDeviceSettings(): Promise<void> {
  if (loaded()) return;
  const stored = await readJson(STORAGE_KEYS.deviceSettings);
  const saved = parseDeviceSettings(stored);
  batch(() => {
    settings.set(saved);
    loaded.set(true);
  });
  stopSync ??= Storage.on("change", async () => {
    const fresh = parseDeviceSettings(await readJson(STORAGE_KEYS.deviceSettings));
    if (JSON.stringify(fresh) !== JSON.stringify(settings())) settings.set(fresh);
  });
}