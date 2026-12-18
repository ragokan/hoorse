// Sources › This device: whether this device gets the Board's alerts (PLAN-v2 §1.10, `notify`, on by default): a push
// on the phone, a notification on the desktop, from the host that reads the Board here. Saved at once in the device's
// prefs, like the reader host; the push registration and the heartbeat follow it (features/push/board-alerts.ts).
// iOS shows no notifications (remote push is off there), so it has no row.
import { platform, type JSX } from "nsh";
import { SettingsRow, Switch } from "../../../ui";
import { boardPrefs, updateBoardPrefs } from "../prefs";

const LABEL = "Notify me on this device";

export function NotifyRow(): JSX.Element | null {
  if (platform.os === "ios") return null;
  return (
    <SettingsRow label={LABEL} hint="Failed checks, requested changes and review requests on your pull requests" testID="sources-notify-row">
      <Switch
        checked={boardPrefs().notify}
        onChange={(notify) => updateBoardPrefs({ notify })}
        accessibilityLabel={LABEL}
        testID="sources-notify"
      />
    </SettingsRow>
  );
}
