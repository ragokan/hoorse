// Trustme's Settings navigation: the device pages it lists, in order. features/settings/navigation.ts reads it through
// `#trustme`, so Hoorse's bundle never holds this module. The pages' content is registered by register.tsx.
import { platform } from "nsh";
import type { SettingsNavigation } from "../../features/settings/navigation";

/** Profile, Appearance, Providers & Google, Notifications, Archived agents, Saved hosts (native only), About. */
export const TRUSTME_DEVICE_PAGES: readonly string[] = ["profile", "appearance", "providers", "notifications", "archived", "hosts", "about"];

export const trustmeSettingsNav: SettingsNavigation = {
  // One household daemon: the Host group (host picker, Projects, Models, MCP servers, Devices) is Hoorse's coding chrome.
  hostGroup: false,
  // Saved hosts only makes sense where the app connects to a daemon of its own (the browser has the one it was served from).
  devicePages: () => (platform.os === "web" ? TRUSTME_DEVICE_PAGES.filter((id) => id !== "hosts") : TRUSTME_DEVICE_PAGES),
};