// The Git feature: the Changes side-panel tab (diff, files, stage/unstage/discard) and the
// contracts Track C's commit/branch/sync/history components plug into. See README.md.
export { registerGitFeature } from "./register";
export { ChangesTab } from "./changes-tab";
export {
  CHANGES_RESOURCE_KEY,
  CHANGES_TAB_KIND,
  changesTarget,
  openChangesTab,
  openRepository,
  CommitBoxSlot,
  SyncActionsSlot,
  BranchButtonSlot,
  HistorySectionSlot,
  CommitDiffSlot,
  gitDialogs,
  registerGitDialogs,
  registerGitComponents,
  type GitChangesContext,
  type GitChangesTarget,
  type GitComponentRegistration,
  type GitDialogs,
  type CommitBoxProps,
  type SyncActionsProps,
  type BranchButtonProps,
  type HistorySectionProps,
  type CommitDiffProps,
  type DiscardConfirmation,
} from "./contracts";
