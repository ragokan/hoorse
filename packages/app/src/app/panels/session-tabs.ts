// Sessions shown in the side panel (`{ kind: "session", sessionID, independent? }`):
// a subagent, which never has a sidebar row, and the way back to a parent from a chat in the panel.
// The opener is here; the session feature registers the "session" tab kind that renders it (the side
// chat panel, `parentSessionID` null when `independent`).
import { untracked } from "nsh";
import { shellHosts } from "../hosts";
import { navigate, route } from "../navigation/router";
import { activeSidePanelScope } from "./active";
import { hideSidePanel, openInSidePanel, sidePanel, type SidePanelScope } from "./side-panel-store";
import { panelTabKind } from "./tab-kinds";

export const SESSION_TAB_KIND = "session";

/** A session's tab in a folder's side panel. */
export interface SessionTabTarget {
  kind: typeof SESSION_TAB_KIND;
  [field: string]: unknown;
  hostId: string;
  sessionID: string;
  /** The session works in another folder than the panel's (panel.tsx renders it without a parent). */
  independent?: true;
}

export interface OpenSessionInSidePanelInput {
  hostId: string;
  sessionId: string;
}

/**
 * Shows a session in the route folder's side panel: the tab already showing it (a session or a side
 * chat tab), else a new `session` tab. Where it can't (no folder on the route, the session is the route's
 * own, or no feature registered the `session` kind yet) it opens the session's route instead, putting
 * the folder's sheet down and giving the chat the focus (use-parent-agent.ts).
 */
export function openSessionInSidePanel(input: OpenSessionInSidePanelInput): void {
  untracked(() => {
    const scope = activeSidePanelScope();
    const current = route();
    const routeSessionId = current.kind === "session" && current.hostId === input.hostId ? current.sessionId : null;
    if (!scope || scope.hostId !== input.hostId || routeSessionId === input.sessionId || !panelTabKind(SESSION_TAB_KIND)) {
      openSessionRoute(input, scope);
      return;
    }
    const existing = sidePanel(scope).tabs.find(
      (tab) => (tab.target.kind === SESSION_TAB_KIND || tab.target.kind === "side-chat") && tab.target.sessionID === input.sessionId,
    );
    if (existing) {
      openInSidePanel({ scope, target: existing.target });
      return;
    }
    // Another folder than the panel's (resolveFolderIdentity, as the route's scope resolves it).
    const folder = shellHosts().sessionFolder(input.hostId, input.sessionId);
    const independent = !!folder && folder !== scope.folder;
    const target: SessionTabTarget = {
      kind: SESSION_TAB_KIND,
      hostId: input.hostId,
      sessionID: input.sessionId,
      ...(independent ? { independent: true as const } : {}),
    };
    openInSidePanel({ scope, target });
  });
}

function openSessionRoute(input: OpenSessionInSidePanelInput, scope: SidePanelScope | null) {
  if (scope) hideSidePanel(scope, "sheet");
  navigate({ kind: "session", hostId: input.hostId, sessionId: input.sessionId });
}