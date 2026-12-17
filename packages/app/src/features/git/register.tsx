// Registers the Git feature with the shell: the fixed Git tab kind (the Changes kind, shown after
// Files by the side-panel store) and Track C's components, dialogs and dirty-branch overlay
// through the contract slots. Call `registerGitFeature()` once at startup; it returns a function
// that removes the registrations.
import { registerPanelTabKind } from "../../app";
import { ChangesTab } from "./changes-tab";
import { CHANGES_RESOURCE_KEY, CHANGES_TAB_KIND, type GitChangesTarget } from "./contracts";
import { registerGitComponents } from "./register-c";

export function registerGitFeature(): () => void {
  const removeTab = registerPanelTabKind<GitChangesTarget>({
    kind: CHANGES_TAB_KIND,
    title: () => "Git",
    icon: () => "git-branch",
    tooltip: () => "Changes, commits and branches",
    resourceKey: () => CHANGES_RESOURCE_KEY,
    persist: true,
    render: (props) => <ChangesTab scope={props.scope} active={props.active} />,
  });
  const removeTrackC = registerGitComponents();
  return () => {
    removeTrackC();
    removeTab();
  };
}
