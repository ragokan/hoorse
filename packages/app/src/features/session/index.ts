// The session frame: the session route's screen (header, timeline, pending cards, composer) and the
// folder route's. See README.md.
import { registerScreen, registerService } from "../../app";
import type { Core } from "../../core";
import { FolderScreen } from "./FolderScreen";
import { openSessionReadService } from "./open-session-read";
import { formDraftHostsService } from "./form-drafts-service";
import { SessionScreen } from "./SessionScreen";
import { registerSessionTabKind, registerSideChatTabKind } from "./side-chat";

export { openSessionRewind } from "./turn-actions";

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