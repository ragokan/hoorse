// The Work card's cross-feature seams: opening a repository and navigating to a need's session.
//   Contract: ~/.local/state/hoorse/work-card/INTERFACES.md §6
import { openUrl } from "nsh";
import type { CheckoutState } from "@hoorse/protocol/work";
import { navigate, openSessionInSidePanel, type SidePanelScope } from "../../app";
import { openRepository } from "./open-repository";
import { jumpToMessage, scrollWorkStreamToEnd, type JumpTarget } from "./jump";
import type { Need } from "./needs";

/** What a Repository row opens through: the seam first, the branch pull request URL when the seam declines. */
export interface RepositoryOpeners {
  seam: (scope: SidePanelScope, checkoutPath: string) => boolean;
  url: (url: string | null | undefined) => void;
}

/** A checkout row (or a work tree's PR row) pressed: the Changes tab through the seam, else the branch PR URL (nothing without one). */
export function openCheckout(
  scope: SidePanelScope,
  checkout: Pick<CheckoutState, "path" | "pr">,
  via: RepositoryOpeners = { seam: openRepository, url: openRepositoryUrl },
): void {
  if (via.seam(scope, checkout.path)) return;
  via.url(checkout.pr?.url);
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
