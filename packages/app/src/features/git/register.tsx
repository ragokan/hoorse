// Registers the Git feature with the shell: the fixed Git tab kind (the Changes kind, shown after
// Files by the side-panel store) and the dirty-branch dialog as an app-wide overlay, so it shows above
// the tab wherever it was asked from. Call `registerGitFeature()` once at startup; it returns a function
// that removes the registrations.
import { registerOverlay, registerPanelTabKind } from "../../app";
import { ChangesTab } from "./changes-tab";
import { CHANGES_RESOURCE_KEY, CHANGES_TAB_KIND, type GitChangesTarget } from "./contracts";
import { DirtySwitchHost } from "./dialogs";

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
  const removeDialog = registerOverlay(() => <DirtySwitchHost />);
  return () => {
    removeDialog();
    removeTab();
  };
}
