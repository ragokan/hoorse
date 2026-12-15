// What the current route is about (host, session, folder), read from the shell's route and the Core.
import type { Core } from "../../core";
import { activeSidePanelScope, route, sidePanel, sidePanelFocus } from "../../app";

/** The focused panel tab's kind, as the folder contributions read it (folder-registration.tsx). */
export type FocusedTabKind = "file" | "session" | "side-chat" | "files" | null;

export interface CommandContext {
  /** The route's host (a Core host id), or "". */
  serverId: string;
  sessionID: string | null;
  directory: string | undefined;
  /** The side panel's folder for the route (the source's folder identity). */
  panelDirectory: string | undefined;
  /**
   * The panel tab the user is in (the panel has the focus), or the route session itself when the
   * chat has it: folder-registration.tsx's active tab / focused session. Null when neither (a
   * folder screen with the chat focused).
   */
  focusedTabKind: FocusedTabKind;
  /** The focused tab's session (a session/side-chat tab), else null. */
  focusedTabSessionID: string | null;
  /** The focused tab's file path (a file tab), else null. */
  focusedTabFilePath: string | null;
  /** The session the folder actions act on: the focused tab's, else the route's. */
  focusedSessionID: string | null;
  projectID: string | undefined;
  /** The host is connected (the source also requires the session.write permission). */
  writable: boolean;
  archived: boolean;
  routeKind: string;
}

export function commandContext(core: Core): CommandContext {
  const current = route();
  const serverId = "hostId" in current && current.hostId ? current.hostId : "";
  const host = serverId ? core.host(serverId) : undefined;
  const sessionID = current.kind === "session" ? current.sessionId : null;
  const session = sessionID ? host?.session(sessionID) : undefined;
  let directory = session?.location.directory;
  if (current.kind === "folder") directory = current.folder.startsWith("/") ? current.folder : "/";
  if (current.kind === "new") directory = undefined;
  const panelDirectory = activeSidePanelScope()?.folder ?? directory;
  // folder-registration.tsx: the focused panel tab when the panel has the folder's focus;
  // otherwise the route session stands in as the session tab.
  const panelScope = activeSidePanelScope();
  let focusedTabKind: FocusedTabKind = sessionID ? "session" : null;
  let focusedTabSessionID: string | null = null;
  let focusedTabFilePath: string | null = null;
  if (panelScope && sidePanelFocus(panelScope) === "panel") {
    const panel = sidePanel(panelScope);
    const target = panel.activeTabId === "files" ? { kind: "files" as const } : panel.tabs.find((t) => t.id === panel.activeTabId)?.target;
    const kind = target?.kind;
    focusedTabKind = kind === "file" || kind === "session" || kind === "side-chat" || kind === "files" ? kind : null;
    if (kind === "session" || kind === "side-chat") {
      const id = (target as { sessionID?: unknown }).sessionID;
      focusedTabSessionID = typeof id === "string" ? id : null;
    } else if (kind === "file") {
      const path = (target as { path?: unknown }).path;
      focusedTabFilePath = typeof path === "string" ? path : null;
    }
  }
  const project = directory
    ? host?.projects().find((entry) => entry.canonical === directory || (entry.sandboxes ?? []).includes(directory!))
    : undefined;
  return {
    serverId,
    sessionID,
    directory,
    panelDirectory: directory ? panelDirectory : undefined,
    focusedTabKind,
    focusedTabSessionID,
    focusedTabFilePath,
    focusedSessionID: focusedTabSessionID ?? sessionID,
    projectID: project?.id ?? session?.projectID,
    writable: Boolean(host?.connected()),
    archived: Boolean(session?.time.archived),
    routeKind: current.kind,
  };
}
