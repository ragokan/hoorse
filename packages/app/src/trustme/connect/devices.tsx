// Settings → Devices: this person's devices (name, platform, added, last seen, "this device") and Remove. A new device signs
// in itself, through Cloudflare's sign-in page (sign-in.tsx).
import { cleanup, signal, View } from "nsh";
import { describeTimeAgo, nowMinute, type HostStore, useCore } from "../../core";
import { navigate } from "../../app";
import { Alert, Button, confirmDialog, SettingsCard, SettingsRow, SettingsSection, StatusBadge, UiText } from "../../ui";
import { trustmeHost } from "../people/host";
import { TRUSTME_HOST_ID } from "./host";
import { trustmeDevices } from "./store";
import type { TrustmeDevice } from "./types";

const PLATFORM_NAMES: Record<string, string> = { macos: "Mac", ios: "iPhone or iPad", android: "Android", web: "Web browser" };

/** `Android · added 3d ago · last seen 5m ago`. */
export function deviceDetail(device: TrustmeDevice, now: number): string {
  const parts = [PLATFORM_NAMES[device.platform] ?? device.platform, `added ${describeTimeAgo(device.createdAt, now).label}`];
  if (device.lastSeenAt !== undefined) parts.push(`last seen ${describeTimeAgo(device.lastSeenAt, now).label}`);
  return parts.join(" · ");
}

function DeviceRow(props: { device: TrustmeDevice; onRemove: (device: TrustmeDevice) => void }) {
  return (
    <SettingsRow label={props.device.name} hint={deviceDetail(props.device, nowMinute())} stackOnCompact testID={`device-row-${props.device.id}`}>
      <View class="flex-row items-center gap-2">
        <If when={props.device.current}>
          <View testID="device-this">
            <StatusBadge variant="muted" label="This device" />
          </View>
        </If>
        <Button variant="outline" size="sm" testID={`device-remove-${props.device.id}`} onPress={() => props.onRemove(props.device)}>
          Remove
        </Button>
      </View>
    </SettingsRow>
  );
}

function DevicesBody(props: { host: HostStore }) {
  const core = useCore();
  const store = trustmeDevices(props.host);
  cleanup(store.retain());
  const error = signal<string | null>(null);

  async function remove(device: TrustmeDevice) {
    const own = device.current;
    const ok = await confirmDialog({
      title: own ? "Sign out of this device?" : `Remove ${device.name}?`,
      message: own
        ? "You'll sign in here again with your account."
        : "It is signed out at once; signing in there again brings it back.",
      confirmLabel: own ? "Sign out" : "Remove",
      destructive: true,
    });
    if (!ok) return;
    error.set(null);
    try {
      await store.revoke(device.id);
      if (own) {
        await core.registry.signOutBuiltIn();
        navigate({ kind: "welcome" }, { replace: true });
      } else {
        await store.refresh();
      }
    } catch (failure) {
      error.set(failure instanceof Error ? failure.message : "Could not remove that device.");
    }
  }

  return (
    <View testID="devices-page">
      <SettingsSection title="Your devices" testID="devices-list-section">
        <SettingsCard testID="devices-list">
          <If
            when={store.data()}
            else={
              <SettingsRow label={store.state().phase === "error" ? "Could not load your devices." : "Loading your devices…"} testID="devices-loading" />
            }
          >
            {(devices) => (
              <Each of={devices()} key={(device) => device.id}>
                {(device) => <DeviceRow device={device()} onRemove={(item) => void remove(item)} />}
              </Each>
            )}
          </If>
        </SettingsCard>
        <If when={error()}>
          <Alert variant="error" size="sm" description={error() ?? ""} testID="devices-error" />
        </If>
      </SettingsSection>
    </View>
  );
}

export function TrustmeDevicesPage() {
  const core = useCore();
  const host = () => trustmeHost(core);
  return (
    <If when={host()} else={<UiText color="foreground-muted" testID="devices-no-host">Trustme is not connected yet.</UiText>}>
      {(connected) => <DevicesBody host={connected()} />}
    </If>
  );
}

export { TRUSTME_HOST_ID };
