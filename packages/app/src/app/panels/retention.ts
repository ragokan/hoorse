// Tab retention (side-panel/retention.ts): the active tab and the most recent tabs before it
// stay mounted (hidden), up to the shared limit of three, so switching away and back keeps a
// file's or a side chat's scroll position and drafts.
const RETAINED_PANEL_TAB_LIMIT = 3;

/**
 * visitPanelTab: most-recent-first, the just-visited tab at the head, capped at the limit. `openTabIds` is every tab
 * the panel has now. A close frees its place: the closed tab is forgotten here, so it holds none of the three. A tab
 * that was dropped from the list is not brought back to fill that place: it mounts again only when it is visited.
 * Returns `recent` itself when nothing changes.
 */
export function visitPanelTab(
  recent: readonly string[],
  activeTabId: string,
  openTabIds: readonly string[],
): readonly string[] {
  const open = new Set(openTabIds);
  const others = recent.filter((tabId) => tabId !== activeTabId && open.has(tabId));
  const next = [activeTabId, ...others].slice(0, RETAINED_PANEL_TAB_LIMIT);
  return next.length === recent.length && next.every((tabId, at) => tabId === recent[at]) ? recent : next;
}
