// The Work card's cross-feature seams: opening a repository and jumping to a need.
//   Contract: ~/.local/state/hoorse/work-card/INTERFACES.md §6
import { openUrl } from "nsh";
import type { CheckoutState } from "@hoorse/protocol/work";
import { openSessionInSidePanel, type SidePanelScope } from "../../app";
import { openRepository } from "./open-repository";
import { jumpToMessage, scrollStreamToEnd, type JumpTarget } from "../timeline";
import type { Need } from "./needs";

/** What a Repository row opens through: the seam first, the branch pull request URL when the seam declines. */
export interface RepositoryOpeners {
  seam: (scope: SidePanelScope, checkoutPath: string) => boolean;
  url: (url: string | null | undefined) => void;
}

/** A checkout row (or a work tree's PR row) pressed: the Git tab through the seam, else the branch PR URL (nothing without one). */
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

/** Follows a need's jump: the session's message jumps; the dock scrolls to the end; a subagent's opens that session. */
export function jumpToNeed(hostId: string, cardSessionId: string, need: Need): void {
  const jump = need.jump;
  if (jump.kind === "dock") {
    scrollStreamToEnd(hostId, cardSessionId);
    return;
  }
  if (jump.kind === "session") {
    // A subagent's pending input: open it where the card lives (the side panel when one is open).
    openSessionInSidePanel({ hostId, sessionId: jump.sessionID });
    return;
  }
  const target: JumpTarget = { hostId, sessionId: jump.sessionID, messageID: jump.messageID, ...(jump.callID ? { callID: jump.callID } : {}) };
  void jumpToMessage(target);
}
