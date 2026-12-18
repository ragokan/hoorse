// The Sources sheet's "This device" group (PLAN-v2 §1.8, §1.10): the device's own Board settings, saved in its prefs.
// Its rows are slices N2's and B9's.
import { View, type JSX } from "nsh";
import { SectionHeader, SettingsCard } from "../../../ui";
import { NotifyRow } from "./notify-row";
import { SidebarRow } from "./sidebar-row";

export function DeviceGroup(): JSX.Element {
  return (
    <View class="gap-2" testID="sources-device-group">
      <SectionHeader title="This device" />
      <SettingsCard>
        <NotifyRow />
        <SidebarRow />
      </SettingsCard>
    </View>
  );
}
