// Settings → Devices: this person's devices (name, platform, added, last seen, "this device"), Remove, and Add a device: a code,
// its QR (`<scheme>://signin?code=…`) and the time it has left. The code is shown on a signed-in device (or the web page) and typed
// into, or scanned by the phone's camera for, the new device's sign-in screen.
import { cleanup, signal, View } from "nsh";
import { describeTimeAgo, nowMinute, type HostStore, useCore } from "../../core";
import { navigate } from "../../app";
import { Alert, Button, confirmDialog, SettingsCard, SettingsRow, SettingsSection, StatusBadge, UiText } from "../../ui";
import { trustmeHost } from "../people/host";
import { displayCode } from "./code";
import { TRUSTME_HOST_ID } from "./host";
import { signInLink } from "./link";
import { QrView } from "./QrView";
import { trustmeDevices } from "./store";
import type { DevicePairing, TrustmeDevice } from "./types";

const PLATFORM_NAMES: Record<string, string> = { macos: "Mac", ios: "iPhone or iPad", android: "Android", web: "Web browser" };

/** `Android · added 3d ago · last seen 5m ago`. */
export function deviceDetail(device: TrustmeDevice, now: number): string {
  const parts = [PLATFORM_NAMES[device.platform] ?? device.platform, `added ${describeTimeAgo(device.createdAt, now).label}`];
  if (device.lastSeenAt !== undefined) parts.push(`last seen ${describeTimeAgo(device.lastSeenAt, now).label}`);
  return parts.join(" · ");
}

/** `9:41`: the time a code has left, or null once it has none. */
export function timeLeft(expiresAt: number, now: number): string | null {
  const seconds = Math.ceil((expiresAt - now) / 1000);
  if (seconds <= 0) return null;
  return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")}`;
}

function AddDevice(props: { host: HostStore; scheme: string }) {
  const store = trustmeDevices(props.host);
  const pairing = signal<DevicePairing | null>(null);
  const busy = signal(false);
  const error = signal<string | null>(null);
  const now = signal(Date.now());
  const timer = setInterval(() => now.set(Date.now()), 1000);
  cleanup(() => clearInterval(timer));
  const left = () => {
    const current = pairing();
    return current ? timeLeft(current.expiresAt, now()) : null;
  };

  async function pair() {
    busy.set(true);
    error.set(null);
    try {
      pairing.set(await store.pair());
      now.set(Date.now());
    } catch (failure) {
      error.set(failure instanceof Error ? failure.message : "Could not make a code.");
    } finally {
      busy.set(false);
    }
  }

  return (
    <SettingsSection title="Add a device" testID="devices-add-section">
      <SettingsCard>
        <SettingsRow label="Another phone, tablet or computer" hint="Open Trustme there and enter the code, or scan the QR code with its camera." stackOnCompact>
          <Button variant="default" size="md" loading={busy()} testID="devices-add" onPress={() => void pair()}>
            {pairing() ? "New code" : "Add a device"}
          </Button>
        </SettingsRow>
        <If when={pairing()}>
          {(current) => (
            <View class="items-center gap-3 border-t border-border p-4" testID="devices-pairing">
              <If
                when={left()}
                else={
                  <UiText size="base" color="foreground-muted" testID="devices-pairing-expired">
                    This code has expired. Make a new one.
                  </UiText>
                }
              >
                {(remaining) => (
                  <>
                    <UiText size="2xl" weight="medium" class="font-mono" testID="devices-pairing-code">
                      {displayCode(current().code)}
                    </UiText>
                    <QrView text={signInLink(props.scheme, current().code)} size={176} testID="devices-pairing-qr" />
                    <UiText size="sm" color="foreground-muted" testID="devices-pairing-left">
                      {`Valid for ${remaining()}`}
                    </UiText>
                  </>
                )}
              </If>
            </View>
          )}
        </If>
      </SettingsCard>
      <If when={error()}>
        <Alert variant="error" size="sm" description={error() ?? ""} testID="devices-add-error" />
      </If>
    </SettingsSection>
  );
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

function DevicesBody(props: { host: HostStore; scheme: string }) {
  const core = useCore();
  const store = trustmeDevices(props.host);
  cleanup(store.retain());
  const error = signal<string | null>(null);

  async function remove(device: TrustmeDevice) {
    const own = device.current;
    const ok = await confirmDialog({
      title: own ? "Sign out of this device?" : `Remove ${device.name}?`,
      message: own
        ? "You'll need a new code to sign in here again."
        : "It is signed out at once and needs a new code to come back.",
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
      <AddDevice host={props.host} scheme={props.scheme} />
    </View>
  );
}

export function TrustmeDevicesPage(props: { scheme: string }) {
  const core = useCore();
  const host = () => trustmeHost(core);
  return (
    <If when={host()} else={<UiText color="foreground-muted" testID="devices-no-host">Trustme is not connected yet.</UiText>}>
      {(connected) => <DevicesBody host={connected()} scheme={props.scheme} />}
    </If>
  );
}

export { TRUSTME_HOST_ID };
