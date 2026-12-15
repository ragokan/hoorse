// There is no IPC: the Settings section calls these handlers directly (desktop-settings-ui.ts).
import type { DesktopSettingsStore } from "./desktop-settings";

export type DesktopCommandHandler = (args?: Record<string, unknown>) => unknown;

export function createDesktopSettingsCommandHandlers({
  settingsStore,
  onRunWhileOpenChange = () => {},
}: {
  settingsStore: DesktopSettingsStore;
  /** Runs after the new value is saved, so a start or release never outruns the setting. */
  onRunWhileOpenChange?: (enabled: boolean) => void;
}): Record<string, DesktopCommandHandler> {
  return {
    get_desktop_settings: () => settingsStore.get(),
    patch_desktop_settings: async (args) => {
      const before = await settingsStore.get();
      const next = await settingsStore.patch(args);
      if (next.daemon.runWhileOpen !== before.daemon.runWhileOpen) {
        onRunWhileOpenChange(next.daemon.runWhileOpen);
      }
      return next;
    },
  };
}
