// The settings feature: the settings route's screen (two-pane frame) and the device pages it owns
// (Appearance, Shortcuts, About).
// `registerSettingsFeature()` registers them; src/features/index.ts calls it once at startup.
import { registerScreen, registerSettingsPage, settingsPage, type SettingsPage } from "../../app";
import { SettingsScreen } from "./frame";
import { AboutPage } from "./pages/about";
import { AppearancePage } from "./pages/appearance";
import { ShortcutsPage } from "./pages/shortcuts";

export { SettingsScreen, SettingsSearchTrigger, selectSettingsHost, openDeviceHost, addHostFromSettings } from "./frame";
export { AboutPage } from "./pages/about";
export { AppearancePage } from "./pages/appearance";
export { AppearancePreview } from "./pages/appearance-preview";
export { ShortcutsPage } from "./pages/shortcuts";

/** Fills a default page's content, keeping its label, icon and place. */
export function fillSettingsPage(id: string, scope: "device" | "host", render: NonNullable<SettingsPage["render"]>): () => void {
  const base = settingsPage(id, scope === "host" ? "_" : undefined);
  if (!base) throw new Error(`No ${scope} settings page "${id}".`);
  return registerSettingsPage({ ...base, render });
}

let removers: (() => void)[] | null = null;

/** Registers the settings screen and its device pages. Returns a remover. */
export function registerSettingsFeature(): () => void {
  if (removers) return uninstallSettings;
  removers = [
    registerScreen("settings", SettingsScreen),
    fillSettingsPage("appearance", "device", () => <AppearancePage />),
    fillSettingsPage("shortcuts", "device", () => <ShortcutsPage />),
    fillSettingsPage("about", "device", () => <AboutPage />),
  ];
  return uninstallSettings;
}

export function uninstallSettings(): void {
  for (const remove of (removers ?? []).reverse()) remove();
  removers = null;
}
