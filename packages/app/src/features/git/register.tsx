// Registers the Git feature with the shell: the Changes tab kind (closable, one per side panel,
// resource key CHANGES_RESOURCE_KEY) and Track C's components, dialogs and dirty-branch overlay
// through the contract slots. Call `registerGitFeature()` once at startup; it returns a function
// that removes the registrations.
import { registerPanelTabKind } from "../../app";
import { ChangesTab } from "./changes-tab";
import { CHANGES_RESOURCE_KEY, CHANGES_TAB_KIND, type GitChangesTarget } from "./contracts";
import { registerGitComponents } from "./register-c";

export function registerGitFeature(): () => void {
  const removeTab = registerPanelTabKind<GitChangesTarget>({
    kind: CHANGES_TAB_KIND,
    title: () => "Changes",
    icon: () => "git-branch",
    tooltip: () => "Review changes, stage and commit",
    resourceKey: () => CHANGES_RESOURCE_KEY,
    persist: true,
    render: (props) => (
      <ChangesTab
        scope={props.scope}
        active={props.active}
        target={() => props.target() as GitChangesTarget}
      />
    ),
  });
  const removeTrackC = registerGitComponents();
  return () => {
    removeTrackC();
    removeTab();
  };
}
