// The sidebar nav items' visibility (the restored sidebarNavItems preference, dropped with
// Settings > Sidebar in 42b5cb26ab): which of the fixed-order top rows the user hid. Shortcuts are
// registered outside the rows, so hiding an item never takes its shortcut away.
import { trustme } from "#trustme";
import type { SidebarNavPreference } from "../../ui";

const NAV_IDS = ["new-workspace", "history", "automations", "machine-snapshot", "board"] as const;

export type SidebarNavId = (typeof NAV_IDS)[number];

/** The top rows in their fixed order (NavRows' NAV_ITEMS). Trustme builds have no Board. */
export const SIDEBAR_NAV_IDS: readonly SidebarNavId[] = trustme ? NAV_IDS.filter((id) => id !== "board") : NAV_IDS;

/** Each row's label: New session is the catalog's new-workspace title. */
export const SIDEBAR_NAV_LABELS: Record<SidebarNavId, string> = {
  "new-workspace": "New session",
  history: "History",
  automations: "Automations",
  "machine-snapshot": "Machine",
  board: "Board",
};

/** Rows that stay hidden until the user turns them on (Settings > Appearance > Sidebar, or the palette for Automations). */
const HIDDEN_BY_DEFAULT: ReadonlySet<SidebarNavId> = new Set(["automations"]);

function savedId(key: string): SidebarNavId | null {
  return (SIDEBAR_NAV_IDS as readonly string[]).includes(key) ? (key as SidebarNavId) : null;
}

/**
 * The items to show, in the fixed order: saved entries decide theirs (the first for an item wins); an item with no entry
 * shows unless it is hidden by default (Automations). An item newer than the saved list (Board) shows until the user hides it.
 */
export function resolveVisibleSidebarNavItems(preferences: readonly SidebarNavPreference[]): SidebarNavId[] {
  const hidden = new Set<SidebarNavId>();
  const decided = new Set<SidebarNavId>();
  for (const preference of preferences) {
    const id = savedId(preference.key);
    if (!id || decided.has(id)) continue;
    decided.add(id);
    if (!preference.visible) hidden.add(id);
  }
  return SIDEBAR_NAV_IDS.filter((id) => !hidden.has(id) && (decided.has(id) || !HIDDEN_BY_DEFAULT.has(id)));
}

/** Every item's visibility in the fixed order, with one item's changed (saved back as sidebarNavItems). */
export function setSidebarNavItemVisible(
  preferences: readonly SidebarNavPreference[],
  key: SidebarNavId,
  visible: boolean,
): SidebarNavPreference[] {
  const shown = new Set(resolveVisibleSidebarNavItems(preferences));
  if (visible) shown.add(key);
  else shown.delete(key);
  return SIDEBAR_NAV_IDS.map((id) => ({ key: id, visible: shown.has(id) }));
}
