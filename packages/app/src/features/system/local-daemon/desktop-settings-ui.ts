// The app's view of the desktop
// settings main keeps (`get_desktop_settings`, `patch_desktop_settings`), with the source's optimistic
// update, rollback and error toasts (desktop/hooks/desktop-ipc-error.ts). The query and the mutation
// are signals here. Only `daemon.runWhileOpen` has a reader: Settings › Notifications keeps its own
// sound setting (desktop-settings.ts).
import { signal } from "nsh";
import type { DesktopSettings, DesktopSettingsPatch } from "@hoorse/protocol/desktop-bridge";
import { isRecord } from "@hoorse/protocol/guards";
import { toast } from "../../../ui";
import { invokeDesktopCommand, localDaemonAvailable } from "./local-daemon-native";

const DEFAULT_DESKTOP_SETTINGS: DesktopSettings = {
  notifications: { playSound: true },
  daemon: { runWhileOpen: false },
};

/** desktop-ipc-error.ts `reportDesktopIpcError`. */
function reportDesktopIpcError(input: { logLabel: string; message: string; error: unknown }): void {
  console.error(input.logLabel, input.error);
  toast.error(input.message);
}

const data = signal<DesktopSettings | undefined>(undefined);
const saving = signal(0);
let loading: Promise<void> | null = null;

function load(): void {
  if (data() !== undefined || loading) return;
  // `staleTime: Infinity`: read once; a failure is reported and read again on the next mount.
  loading = loadDesktopSettings()
    .then((settings) => data.set(settings))
    .catch((error) =>
      reportDesktopIpcError({
        error,
        message: "Unable to load desktop settings.",
        logLabel: "[DesktopSettings] Failed to load settings",
      }),
    )
    .finally(() => {
      loading = null;
    });
}

export function useDesktopSettings(): {
  settings: () => DesktopSettings;
  isSaving: () => boolean;
  updateSettings: (updates: DesktopSettingsPatch) => Promise<void>;
} {
  load();
  const updateSettings = async (updates: DesktopSettingsPatch) => {
    if (!localDaemonAvailable()) {
      return;
    }
    const previous = data() ?? DEFAULT_DESKTOP_SETTINGS;
    data.set(mergeDesktopSettings(previous, updates));
    saving.set(saving() + 1);
    try {
      data.set(await updatePersistedDesktopSettings(updates));
    } catch (saveError) {
      data.set(previous);
      reportDesktopIpcError({
        error: saveError,
        message: "Unable to save desktop settings.",
        logLabel: "[DesktopSettings] Failed to save settings",
      });
      throw saveError;
    } finally {
      saving.set(saving() - 1);
    }
  };
  return {
    settings: () => data() ?? DEFAULT_DESKTOP_SETTINGS,
    isSaving: () => saving() > 0,
    updateSettings,
  };
}

async function loadDesktopSettings(): Promise<DesktopSettings> {
  if (!localDaemonAvailable()) {
    return DEFAULT_DESKTOP_SETTINGS;
  }
  return parseDesktopSettings(await invokeDesktopCommand("get_desktop_settings"));
}

async function updatePersistedDesktopSettings(updates: DesktopSettingsPatch): Promise<DesktopSettings> {
  if (!localDaemonAvailable()) {
    return DEFAULT_DESKTOP_SETTINGS;
  }
  return parseDesktopSettings(await invokeDesktopCommand("patch_desktop_settings", normalizePatch(updates)));
}

function parseDesktopSettings(raw: unknown): DesktopSettings {
  const record = isRecord(raw) ? raw : {};
  const notifications = isRecord(record.notifications) ? record.notifications : {};
  const daemon = isRecord(record.daemon) ? record.daemon : {};
  return {
    notifications: {
      playSound: typeof notifications.playSound === "boolean" ? notifications.playSound : true,
    },
    daemon: { runWhileOpen: daemon.runWhileOpen === true },
  };
}
function mergeDesktopSettings(current: DesktopSettings, updates: DesktopSettingsPatch): DesktopSettings {
  return {
    notifications: { ...current.notifications, ...updates.notifications },
    daemon: { ...current.daemon, ...updates.daemon },
  };
}
function normalizePatch(updates: DesktopSettingsPatch): Record<string, unknown> {
  return {
    ...(updates.notifications ? { notifications: updates.notifications } : {}),
    ...(updates.daemon ? { daemon: updates.daemon } : {}),
  };
}
