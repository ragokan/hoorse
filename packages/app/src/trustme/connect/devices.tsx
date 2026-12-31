// Settings → Devices: this device's Cloudflare sign-in (when it ends, and Sign in again), then this person's devices (name,
// platform, added, last seen, "this device") and Remove. A new device signs in itself, through Cloudflare's sign-in page (sign-in.tsx).
import { cleanup, signal, View } from "nsh";
import { describeTimeAgo, nowMinute, type HostStore, useCore } from "../../core";
import { navigate } from "../../app";
import { Alert, Button, confirmDialog, SettingsCard, SettingsRow, SettingsSection, StatusBadge, UiText } from "../../ui";
import { trustmeHost } from "../people/host";
import { accessStanding, accessTokenOf, type AccessStanding } from "./access";
import { TRUSTME_HOST_ID } from "./host";
import { trustmeDevices } from "./store";
import type { DeviceView } from "@hoorse/protocol/trustme/views";

const PLATFORM_NAMES: Record<string, string> = { macos: "Mac", ios: "iPhone or iPad", android: "Android", web: "Web browser" };

/** `Android · added 3d ago · last seen 5m ago`. */
export function deviceDetail(device: DeviceView, now: number): string {
  const parts = [PLATFORM_NAMES[device.platform] ?? device.platform, `added ${describeTimeAgo(device.createdAt, now).label}`];
  if (device.lastSeenAt !== undefined) parts.push(`last seen ${describeTimeAgo(device.lastSeenAt, now).label}`);
  return parts.join(" · ");
}

/** "Ends in 3 days", or what an ended sign-in means. */
export function accessStandingHint(standing: AccessStanding): string {
  if (standing.ended) return "Ended. Sign in again to connect from anywhere.";
  return `Ends in ${standing.daysLeft} ${standing.daysLeft === 1 ? "day" : "days"}`;
}

/** This device's Cloudflare sign-in: shown when the device carries one (a native app; the web page's is the browser's). */
function SignInSection() {
  const core = useCore();
  const standing = () => {
    const id = core.registry.builtInId;
    return accessStanding(accessTokenOf(id ? core.registry.entry(id) : undefined), nowMinute());
  };
  return (
    <If when={standing()}>
      {(now) => (
        <SettingsSection title="This device" testID="devices-sign-in-section">
          <SettingsCard>
            <SettingsRow label="Cloudflare sign-in" hint={accessStandingHint(now())} stackOnCompact testID="devices-sign-in">
              <Button
                variant={now().renewSoon ? "default" : "outline"}
                size="sm"
                testID="devices-sign-in-again"
                onPress={() => navigate({ kind: "welcome" })}
              >
                Sign in again
              </Button>
            </SettingsRow>
          </SettingsCard>
        </SettingsSection>
      )}
    </If>
  );
}

function DeviceRow(props: { device: DeviceView; onRemove: (device: DeviceView) => void }) {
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

  async function remove(device: DeviceView) {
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
    <View>
      <SignInSection />
      <If when={host()} else={<UiText color="foreground-muted" testID="devices-no-host">Trustme is not connected yet.</UiText>}>
        {(connected) => <DevicesBody host={connected()} />}
      </If>
    </View>
  );
}

export { TRUSTME_HOST_ID };
