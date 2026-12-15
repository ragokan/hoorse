// The card's one seam to the git features' Changes tab: opens the checkout's repository in the side panel.
// Returns whether it handled the open; the Repository rows fall back to the branch pull request URL on false.
// Today it returns false (features/git is not on this branch): the lead swaps the body for the call into
// features/git's openRepository(scope, checkoutPath) once that lands. Do not import features/git from here.
//   Contract: ~/.local/state/hoorse/work-card/INTERFACES.md §11
import type { SidePanelScope } from "../../app";

export function openRepository(_scope: SidePanelScope, _checkoutPath: string): boolean {
  return false;
}
