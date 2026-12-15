// The Work card's cross-feature seams: opening a repository and navigating to a need's session.
//   Contract: ~/.local/state/hoorse/work-card/INTERFACES.md §6
import { openUrl } from "nsh";
import type { CheckoutState } from "@hoorse/protocol/work";
import { navigate, openSessionInSidePanel } from "../../app";
import { jumpToMessage, scrollWorkStreamToEnd, type JumpTarget } from "./jump";
import type { Need } from "./needs";

/**
 * The card's Repository row (a checkout, or a work tree's PR row): opens the checkout's branch pull
 * request URL when it has one, else nothing. One exported seam so the git Changes tab can replace it.
 */
export function openRepository(checkout: CheckoutState | null | undefined): void {
  openRepositoryUrl(checkout?.pr?.url);
}

/** Opens an https URL in the browser (the card's GitHub link and the repository seam). */
export function openRepositoryUrl(url: string | null | undefined): void {
  if (!url) return;
  void openUrl(url).catch(() => undefined);
}

/** Opens a descendant session (in the side panel when one is open, else the route) and jumps to its message. */
async function jumpToDescendant(target: JumpTarget): Promise<void> {
  openSessionInSidePanel({ hostId: target.hostId, sessionId: target.sessionId });
  await jumpToMessage(target);
}

/** Follows a need's jump: this session's message jumps; a descendant's opens that session then jumps; the dock scrolls to the end; a session opens it. */
export function jumpToNeed(hostId: string, cardSessionId: string, need: Need): void {
  const jump = need.jump;
  if (jump.kind === "dock") {
    scrollWorkStreamToEnd(hostId, cardSessionId);
    return;
  }
  if (jump.kind === "session") {
    // A native descendant's need: open it where the card lives (the side panel when one is open).
    openSessionInSidePanel({ hostId, sessionId: jump.sessionID });
    return;
  }
  const target: JumpTarget = { hostId, sessionId: jump.sessionID, messageID: jump.messageID, ...(jump.callID ? { callID: jump.callID } : {}) };
  if (jump.sessionID !== cardSessionId) {
    void jumpToDescendant(target);
    return;
  }
  void jumpToMessage(target);
}

/** Opens a session from the route (used when no side panel is open). */
export function openSession(hostId: string, sessionId: string): void {
  navigate({ kind: "session", hostId, sessionId });
}
