// Sources › This device: whether the sidebar shows the Board's section (PLAN-v2 §1.8, `sidebarSection`). The section's own
// header menu hides it; this row brings it back. A device setting, so it saves at once, not with the sheet's Save.
import { SettingsRow, Switch } from "../../../ui";
import { boardPrefs, updateBoardPrefs } from "../prefs";

export function SidebarRow() {
  return (
    <SettingsRow label="Show in the sidebar" hint="A GitHub section above your sessions, only while something needs you" testID="sources-sidebar-row">
      <Switch
        checked={boardPrefs().sidebarSection}
        onChange={(value) => updateBoardPrefs({ sidebarSection: value })}
        accessibilityLabel="Show in the sidebar"
        testID="sources-sidebar-section"
      />
    </SettingsRow>
  );
}
