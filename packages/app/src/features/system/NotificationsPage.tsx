// Settings › Notifications: the notification permission, "Play sound", and a test notification.
import { signal, View } from "nsh";
import { APP_NAME } from "../../core/native/app-channel";
import { Alert, Button, Icon, SettingsCard, SettingsRow, SettingsSection, Switch, UiText } from "../../ui";
import { loadNotificationSettings, notificationsApi, notificationSound, setNotificationSound } from "./notifications";

export interface PermissionStatus {
  state: "granted" | "unavailable";
  detail: string;
}

type TestState = { status: "idle" } | { status: "sending" } | { status: "success" } | { status: "error"; message: string };

/** NSH's permission as a permission status (granted, or unavailable with why). */
export async function readNotificationPermission(): Promise<PermissionStatus> {
  try {
    let permission = await notificationsApi().permission();
    if (permission === "default") permission = await notificationsApi().requestPermission();
    if (permission === "granted") return { state: "granted", detail: "Desktop notifications are supported." };
    if (permission === "unavailable") return { state: "unavailable", detail: "Desktop notifications are not supported on this platform." };
    return { state: "unavailable", detail: `Notifications are turned off for ${APP_NAME} in System Settings.` };
  } catch {
    return { state: "unavailable", detail: "Desktop notification status is unavailable." };
  }
}

function PermissionRow(props: { status: PermissionStatus | null }) {
  const granted = () => props.status?.state === "granted";
  const showDetail = () => props.status !== null && props.status.detail.trim().length > 0 && !granted();
  return (
    <SettingsRow label="Notification permission" testID="desktop-notifications-permission">
      <View class="items-end gap-1">
        <If when={granted()}>
          <View class="min-w-[88px] flex-row items-center justify-center gap-1 rounded-(--radius-control) border border-transparent bg-surface3 px-2 py-1" testID="desktop-notifications-granted">
            <Icon name="check" size="sm" color="foreground-secondary" />
            <UiText size="sm" color="foreground-secondary">
              Granted
            </UiText>
          </View>
        </If>
        <If when={showDetail()}>
          <UiText size="sm" color="foreground-muted" class="max-w-[220px] text-right" testID="desktop-notifications-permission-detail">
            {props.status?.detail ?? ""}
          </UiText>
        </If>
      </View>
    </SettingsRow>
  );
}

export function NotificationsPage() {
  const status = signal<PermissionStatus | null>(null);
  const refreshing = signal(false);
  const test = signal<TestState>({ status: "idle" });
  void loadNotificationSettings();

  const refresh = async () => {
    refreshing.set(true);
    status.set(await readNotificationPermission());
    refreshing.set(false);
  };
  void refresh();

  const sendTest = async () => {
    test.set({ status: "sending" });
    try {
      const sent = await notificationsApi().show({
        id: "hoorse-test-notification",
        title: `${APP_NAME} notification test`,
        body: "If you can see this, desktop notifications work.",
        silent: !notificationSound(),
      });
      test.set(sent ? { status: "success" } : { status: "error", message: "Notification was not delivered. Check System Settings > Notifications." });
    } catch {
      test.set({ status: "error", message: "Failed to send notification." });
    }
  };

  const granted = () => status()?.state === "granted";

  return (
    <View testID="settings-notifications">
      <SettingsSection
        title="Notifications"
        trailing={
          <Button
            variant="ghost"
            size="sm"
            leftIcon="rotate-cw"
            disabled={refreshing()}
            accessibilityLabel="Refresh notification permission"
            testID="desktop-notifications-refresh"
            onPress={() => void refresh()}
          >
            {refreshing() ? "Refreshing..." : "Refresh"}
          </Button>
        }
      >
        <SettingsCard>
          <PermissionRow status={status()} />
          <SettingsRow label="Play sound" hint="Play a sound when a desktop notification arrives">
            <Switch
              checked={notificationSound()}
              onChange={(value) => setNotificationSound(value)}
              accessibilityLabel="Play sound"
              testID="desktop-notifications-play-sound-switch"
            />
          </SettingsRow>
          <SettingsRow label="Test notification" hint={granted() ? "Send a notification using these settings" : "Allow notification access before testing"}>
            <Button
              variant="outline"
              size="sm"
              disabled={!granted() || refreshing() || test().status === "sending"}
              testID="desktop-notifications-test"
              onPress={() => void sendTest()}
            >
              {test().status === "sending" ? "Sending..." : "Send"}
            </Button>
          </SettingsRow>
        </SettingsCard>
        <If when={test().status === "success"}>
          <Alert
            size="sm"
            variant="success"
            title="Test notification sent"
            description={`${APP_NAME} handed the notification to the operating system.`}
            testID="desktop-notifications-test-success"
          />
        </If>
        <If when={test().status === "error"}>
          <Alert
            size="sm"
            variant="error"
            title="Unable to send test notification"
            description={(test() as { message?: string }).message ?? ""}
            testID="desktop-notifications-test-error"
          />
        </If>
      </SettingsSection>
    </View>
  );
}