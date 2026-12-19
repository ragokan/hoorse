// Settings > Appearance > Sidebar (the restored sidebarNavItems preference): one switch per top
// nav row, all on by default except Automations. Hiding a row never takes its shortcut away (the actions live
// outside the rows), and a saved preference from before the key was dropped applies again.
import { type JSX } from "nsh";
import { appearanceSettings, SettingsCard, SettingsRow, SettingsSection, Switch, updateAppearance } from "../../../ui";
import {
  resolveVisibleSidebarNavItems,
  setSidebarNavItemVisible,
  SIDEBAR_NAV_IDS,
  SIDEBAR_NAV_LABELS,
  type SidebarNavId,
} from "../../sidebar/nav-visibility";

function SidebarNavRow(props: { id: SidebarNavId }): JSX.Element {
  const id = props.id;
  const visible = () => resolveVisibleSidebarNavItems(appearanceSettings().sidebarNavItems).includes(id);
  return (
    <SettingsRow label={SIDEBAR_NAV_LABELS[id]} testID={`appearance-sidebar-nav-row-${id}`}>
      <Switch
        checked={visible()}
        onChange={(value) =>
          updateAppearance({ sidebarNavItems: setSidebarNavItemVisible(appearanceSettings().sidebarNavItems, id, value) })
        }
        accessibilityLabel={SIDEBAR_NAV_LABELS[id]}
        testID={`sidebar-nav-toggle-${id}`}
      />
    </SettingsRow>
  );
}

/** The Sidebar section of Settings > Appearance: which top nav rows show in the sidebar and the phone drawer. */
export function SidebarNavSettingsSection(): JSX.Element {
  return (
    <SettingsSection title="Sidebar" testID="appearance-sidebar-nav">
      <SettingsCard>
        <Each of={SIDEBAR_NAV_IDS} key={(id) => id}>
          {(id) => <SidebarNavRow id={id()} />}
        </Each>
      </SettingsCard>
    </SettingsSection>
  );
}
