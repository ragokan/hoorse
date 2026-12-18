// The Sources sheet's "This device" group (PLAN-v2 §1.8, §1.10): the device's own Board settings, saved in its prefs.
// Its one row is Notify; iOS shows no notifications (remote push is off there), so it has no group.
import { platform, View, type JSX } from "nsh";
import { SectionHeader, SettingsCard } from "../../../ui";
import { NotifyRow } from "./notify-row";

export function DeviceGroup(): JSX.Element | null {
  if (platform.os === "ios") return null;
  return (
    <View class="gap-2" testID="sources-device-group">
      <SectionHeader title="This device" />
      <SettingsCard>
        <NotifyRow />
      </SettingsCard>
    </View>
  );
}