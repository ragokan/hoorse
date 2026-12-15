// The session frame: the session route's screen (header, timeline, pending cards, composer) and the
// folder route's. See README.md.
import { registerScreen, registerService } from "../../app";
import type { Core } from "../../core";
import { FolderScreen } from "./FolderScreen";
import { openSessionReadService } from "./open-session-read";
import { formDraftHostsService } from "./form-drafts-service";
import { SessionScreen } from "./SessionScreen";
import { registerSessionTabKind, registerSideChatTabKind } from "./side-chat";

export { SessionScreen, SessionView, type SessionViewProps } from "./SessionScreen";
export { FOLDER_AGENTLESS_TEXT, FolderScreen, readFolderIdentity, type FolderIdentity } from "./FolderScreen";
export { resolveWorkspaceRouteState, type WorkspaceRouteState } from "./folder-route-state";
export { SessionHeader, WorkspaceHeader, WorkspaceHeaderMenu, sessionSubtitle } from "./header";
export { ArchivedSessionCallout } from "./archived-callout";
export { openSessionRewind, type RewindHandler } from "./turn-actions";
export { SIDE_CHAT_KIND, sideChatTarget, type SideChatTarget } from "./side-chat";

/**
 * Registers the session and folder routes' screens, the side chat and session tab kinds, and the
 * service acknowledging the open chat while it shows (`OpenSessionRead`). Returns their remover.
 */
export function registerSessionFeature(core: Core): () => void {
  const offSession = registerScreen("session", SessionScreen);
  const offFolder = registerScreen("folder", FolderScreen);
  const offSideChat = registerSideChatTabKind();
  const offSessionTab = registerSessionTabKind();
  const offRead = registerService(openSessionReadService(core));
  const offFormDrafts = registerService(formDraftHostsService(core));
  return () => {
    offFormDrafts();
    offRead();
    offSessionTab();
    offSideChat();
    offFolder();
    offSession();
  };
}