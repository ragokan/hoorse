// The settings page registry: the pages Settings lists and routes to.
// The settings feature registers each page's content (`render`); pages without one show a placeholder.
import { computed, signal, type JSX } from "nsh";
import type { IconName } from "../ui";

export type SettingsPageScope = "device" | "host";

export interface SettingsPageProps {
  /** The host a host page is for. */
  hostId?: string;
}

export interface SettingsPage {
  /** Route segment (`settings { page: id }`). */
  id: string;
  label: string;
  /** A ui `Icon` name. */
  icon: IconName;
  scope: SettingsPageScope;
  /** Command Center search words. */
  keywords: readonly string[];
  /** Listed only on macOS desktop with a hardware keyboard, etc. (all hold here). */
  desktopOnly?: boolean;
  hardwareKeyboardOnly?: boolean;
  /** The page body; a placeholder until the settings feature registers it. */
  render?: (props: SettingsPageProps) => JSX.Element;
}

/** SETTINGS_NAVIGATION, in order. */
export const DEFAULT_DEVICE_PAGES: readonly SettingsPage[] = [
  { id: "hosts", label: "Saved hosts", icon: "laptop", scope: "device", keywords: ["connections", "address", "rename", "badge", "local daemon"] },
  { id: "appearance", label: "Appearance", icon: "palette", scope: "device", keywords: [] },
  { id: "shortcuts", label: "Shortcuts", icon: "keyboard", scope: "device", keywords: [], hardwareKeyboardOnly: true },
  { id: "notifications", label: "Notifications", icon: "bell", scope: "device", keywords: [], desktopOnly: true },
  { id: "logs", label: "Logs", icon: "scroll-text", scope: "device", keywords: [] },
  { id: "about", label: "About", icon: "info", scope: "device", keywords: ["version"] },
];

/** HOST_NAVIGATION, in order. */
export const DEFAULT_HOST_PAGES: readonly SettingsPage[] = [
  { id: "projects", label: "Projects", icon: "folder-git-2", scope: "host", keywords: [] },
  { id: "models", label: "Models", icon: "boxes", scope: "host", keywords: [] },
  { id: "mcp", label: "MCP servers", icon: "puzzle", scope: "host", keywords: [] },
  // A daemon's admitted clients.
  { id: "devices", label: "Devices", icon: "monitor-smartphone", scope: "host", keywords: [] },
];

const pages = signal<readonly SettingsPage[]>([...DEFAULT_DEVICE_PAGES, ...DEFAULT_HOST_PAGES]);

/**
 * Adds a page, or fills in / replaces the page with the same id and scope (keeping its place).
 * Returns a function that restores what was there.
 */
export function registerSettingsPage(page: SettingsPage): () => void {
  const list = pages();
  const at = list.findIndex((p) => p.id === page.id && p.scope === page.scope);
  const previous = at >= 0 ? list[at]! : null;
  pages.set(at >= 0 ? list.map((p, i) => (i === at ? page : p)) : [...list, page]);
  return () => {
    const current = pages();
    const i = current.indexOf(page);
    if (i < 0) return;
    pages.set(previous ? current.map((p, j) => (j === i ? previous : p)) : current.filter((_, j) => j !== i));
  };
}

/** The pages of a scope, in order (reactive). */
export function settingsPages(scope: SettingsPageScope = "device"): readonly SettingsPage[] {
  return pages().filter((p) => p.scope === scope);
}

export const allSettingsPages = computed(() => pages());

/** The page a settings route shows: a host page when the route names a host. */
export function settingsPage(id: string, hostId?: string): SettingsPage | undefined {
  const scope: SettingsPageScope = hostId ? "host" : "device";
  return pages().find((p) => p.id === id && p.scope === scope);
}