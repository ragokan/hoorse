// Closing a side panel tab the way a user does (its close button, ⌘W): side-panel/panel.tsx
// closePanelTab. The tab's kind's `beforeClose` may keep it (a side chat archives first).
// `closeSidePanelTabs` stays the unconditional removal (reconciles, purges).
import { untracked } from "nsh";
import { toast } from "../ui";
import { closeSidePanelTabs, isFixedTabId, scopeKey, sidePanel, type SidePanelScope } from "./side-panel-store";
import { panelTabKind } from "./tab-kinds";

const pending = new Map<string, Promise<boolean>>();

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : typeof error === "string" ? error : "";
}

/**
 * Closes a closable tab as the user asked: the kind's `beforeClose`, then the removal. Resolves true
 * once the tab is gone, false when it stays (a fixed tab, a `beforeClose` that said no or threw: its
 * message shows as a toast). A second request for the same tab while one runs gets the same promise.
 */
export function requestCloseSidePanelTab(scope: SidePanelScope, tabId: string): Promise<boolean> {
  if (isFixedTabId(tabId)) return Promise.resolve(false);
  const key = `${scopeKey(scope)}\u0000${tabId}`;
  const running = pending.get(key);
  if (running) return running;
  const request = (async () => {
    const tab = untracked(() => sidePanel(scope).tabs.find((t) => t.id === tabId));
    if (!tab) return false;
    const kind = untracked(() => panelTabKind(tab.target.kind));
    if (kind?.beforeClose) {
      try {
        if (!(await kind.beforeClose({ scope, tabId, target: tab.target }))) return false;
      } catch (error) {
        toast.error(messageOf(error) || "Could not close the tab.");
        return false;
      }
    }
    closeSidePanelTabs(scope, [tabId]);
    return true;
  })().finally(() => pending.delete(key));
  pending.set(key, request);
  return request;
}
