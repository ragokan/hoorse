// The card's one seam to the git features' fixed Git tab: focuses it on the checkout's repository in the side panel.
// Returns whether it handled the open; the Repository rows fall back to the branch pull request URL on false.
//   Contract: ~/.local/state/hoorse/work-card/INTERFACES.md §11
import type { SidePanelScope } from "../../app";
import { openRepository as openChangesRepository } from "../git";

export function openRepository(scope: SidePanelScope, checkoutPath: string): boolean {
  openChangesRepository(scope, checkoutPath);
  return true;
}
