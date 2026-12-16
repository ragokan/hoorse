// Trustme's Settings navigation: the device pages it lists, in order. features/settings/navigation.ts reads it through
// `#trustme`, so Hoorse's bundle never holds this module. The pages' content is registered by register.tsx.
import type { SettingsNavigation } from "../../features/settings/navigation";

/**
 * Profile, Appearance, Providers & Google, Notifications, Archived agents, Devices, About. Devices (connect/register.tsx) is
 * listed everywhere, the web included: a browser is where people make the code that signs a new device in. Hoorse's Saved
 * hosts is not listed: a Trustme build has one host, its own.
 */
export const TRUSTME_DEVICE_PAGES: readonly string[] = ["profile", "appearance", "providers", "notifications", "archived", "devices", "about"];

export const trustmeSettingsNav: SettingsNavigation = {
  // One household daemon: the Host group (host picker, Projects, Models, MCP servers, Devices) is Hoorse's coding chrome.
  hostGroup: false,
  devicePages: () => TRUSTME_DEVICE_PAGES,
};