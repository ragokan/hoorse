// Trustme's connection features, registered at startup (index.ts `registerFeatures`): Settings → Devices, and the sign-out a
// refused credential causes. Loaded on first use, after the first frame.
import { effect, signal, type JSX, untracked, View } from "nsh";
import { navigate, registerService, registerSettingsPage } from "../../app";
import type { Core } from "../../core";
import { Spinner } from "../../ui";
import { TRUSTME_HOST_ID } from "./host";

type DevicesModule = typeof import("./devices");

const devicesModule = signal<DevicesModule | null>(null);
let devicesLoading: Promise<void> | null = null;

function loadDevices(): void {
  devicesLoading ??= import("./devices").then(
    (module) => devicesModule.set(module),
    (error) => console.warn("Trustme's Devices page could not load", error),
  );
}

function DevicesPageSlot(props: { scheme: string }): JSX.Element {
  loadDevices();
  return (
    <If
      when={devicesModule()}
      else={
        <View class="items-center justify-center p-4" testID="devices-loading-page">
          <Spinner size={24} />
        </View>
      }
    >
      {(module) => untracked(() => module().TrustmeDevicesPage({ scheme: props.scheme }))}
    </If>
  );
}

/**
 * The daemon refused this device's credential (it was removed on another device): the device signs out here and the first run
 * comes back, so a removed device never sits on a screen that can't load. A service the shell keeps mounted.
 */
export function RefusedCredentialWatcher(props: { core: Core }): JSX.Element {
  effect(() => {
    const host = props.core.host(TRUSTME_HOST_ID);
    // A refusal on one address while another carries the session is no sign-out: only a host that is not connected.
    if (!host?.link.authFailure?.() || host.connected()) return;
    untracked(() => {
      void props.core.registry.signOutBuiltIn().then(() => navigate({ kind: "welcome" }, { replace: true }));
    });
  });
  return null;
}

export function registerTrustmeConnect(core: Core, scheme: string): () => void {
  const removers = [
    registerSettingsPage({
      id: "devices",
      label: "Devices",
      icon: "monitor-smartphone",
      scope: "device",
      keywords: ["add a device", "sign in", "code", "qr", "remove"],
      render: () => <DevicesPageSlot scheme={scheme} />,
    }),
    registerService(() => <RefusedCredentialWatcher core={core} />),
  ];
  return () => {
    for (const remove of removers.reverse()) remove();
  };
}
