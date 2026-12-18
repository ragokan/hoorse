// Which settings pages the app lists. Hoorse lists every page in the registry, with its Host group. A feature build
// registers its own list (Trustme's device pages, in its order, and no Host group): while one is registered, only the
// listed device pages show, and a route to any other device page opens the first listed one.
import { signal } from "nsh";
import { DEFAULT_SETTINGS_PAGE, settingsPages, type SettingsPage } from "../../app";

export interface SettingsNavigation {
  /** Whether the Host group (the host picker and the host pages) is listed. */
  readonly hostGroup: boolean;
  /** The device pages to list, in order. Read when the list is shown, so a platform can drop one. */
  readonly devicePages: () => readonly string[];
}

const navigation = signal<SettingsNavigation | null>(null);

/** Replaces the app's settings list with `nav` until the returned function runs. */
export function registerSettingsNavigation(nav: SettingsNavigation): () => void {
  navigation.set(nav);
  return () => {
    if (navigation() === nav) navigation.set(null);
  };
}

/** The Host group (the host picker and the host pages) is listed. */
export const hostGroupListed = (): boolean => navigation()?.hostGroup ?? true;

/** The page a bare `/settings` opens on the wide layout: the app's default, or the registered list's first page. */
export function defaultSettingsPageId(): string {
  const nav = navigation();
  return nav ? (nav.devicePages()[0] ?? DEFAULT_SETTINGS_PAGE) : DEFAULT_SETTINGS_PAGE;
}

/** Whether a page is listed (a registered list lists only its device pages). */
export function pageListed(page: SettingsPage): boolean {
  const nav = navigation();
  if (!nav) return true;
  return page.scope === "device" && nav.devicePages().includes(page.id);
}

/** The device pages listed, in order (the registry's order without a registered list). */
export function devicePagesInOrder(): SettingsPage[] {
  const pages = settingsPages("device");
  const nav = navigation();
  if (!nav) return [...pages];
  return nav.devicePages().flatMap((id) => pages.filter((page) => page.id === id));
}

/**
 * The page (and host) a settings route shows: the one it names, or the default page when it names none, a device page not
 * listed, or a host while the Host group is not listed (Hoorse's "Saved hosts › host" included).
 */
export function settingsRouteView(page: string, hostId?: string): { page: string; hostId?: string } {
  const nav = navigation();
  if (!nav) return { page: page || DEFAULT_SETTINGS_PAGE, ...(hostId ? { hostId } : {}) };
  if (hostId && nav.hostGroup) return { page, hostId };
  return { page: page && !hostId && nav.devicePages().includes(page) ? page : defaultSettingsPageId() };
}