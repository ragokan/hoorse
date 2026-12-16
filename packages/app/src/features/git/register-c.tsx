// Track C's registration into the Changes tab's slots (features/git/contracts.ts).
// `registerGitFeature()` (register.tsx) calls `registerGitComponents()` once at startup, so
// loading the Git feature mounts Track C's five components (commit box, sync actions, branch
// button, history section, commit diff), registers its dialogs (`gitDialogs`) and adds the
// dirty-branch dialog host as an app-wide overlay so the dialog shows above the Changes tab
// wherever it was asked from. A test entry may call it directly when it does not register the tab
// (dev/TrackCEntry.tsx does). Returns a remover.

import { registerOverlay } from "../../app";
import { registerGitComponents as registerSlots } from "./contracts";
import { CommitBox } from "./commit-box";
import { SyncActions } from "./sync-actions";
import { BranchButton } from "./branch-sheet";
import { HistorySection } from "./history";
import { CommitDiff } from "./commit-diff";
import { DirtySwitchHost, gitDialogs } from "./dialogs";

let removers: (() => void)[] | null = null;

export function registerGitComponents(): () => void {
  if (removers) return uninstallGitComponents;
  removers = [
    registerSlots({
      CommitBox,
      SyncActions,
      BranchButton,
      HistorySection,
      CommitDiff,
      dialogs: gitDialogs,
    }),
    registerOverlay(() => <DirtySwitchHost />),
  ];
  return uninstallGitComponents;
}

export function uninstallGitComponents(): void {
  for (const remove of (removers ?? []).reverse()) remove();
  removers = null;
}
