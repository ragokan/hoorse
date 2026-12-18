// Trustme's connection features, registered at startup (index.ts `registerFeatures`): Settings → Devices, the sign-out a
// refused credential causes, and the sign-in again an ended Access sign-in needs. Loaded on first use, after the first frame.
import { effect, signal, type JSX, untracked, View } from "nsh";
import { navigate, registerService, registerSettingsPage } from "../../app";
import type { Core } from "../../core";
import { Spinner } from "../../ui";
import { trustmeHost } from "../people/host";
import { accessStanding, accessTokenOf } from "./access";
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

function DevicesPageSlot(): JSX.Element {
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
      {(module) => untracked(() => module().TrustmeDevicesPage())}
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

/**
 * The device's Access sign-in ended and Trustme can't connect (the tunnel wants it; the tailnet, at home, doesn't): the app opens
 * the sign-in again, once for that sign-in. "Connecting" right after the app opens is not a failure yet; "offline" is. A service
 * the shell keeps mounted.
 */
export function AccessRenewalWatcher(props: { core: Core; now?: () => number }): JSX.Element {
  let asked: string | null = null;
  effect(() => {
    const id = props.core.registry.builtInId;
    const entry = id ? props.core.registry.entry(id) : undefined;
    const token = accessTokenOf(entry);
    if (!entry?.password || !token || token === asked) return;
    if (trustmeHost(props.core)?.link.status() !== "offline") return;
    if (!accessStanding(token, (props.now ?? Date.now)())?.ended) return;
    asked = token;
    untracked(() => navigate({ kind: "welcome" }));
  });
  return null;
}

export function registerTrustmeConnect(core: Core): () => void {
  const removers = [
    registerSettingsPage({
      id: "devices",
      label: "Devices",
      icon: "monitor-smartphone",
      scope: "device",
      keywords: ["sign in", "sign out", "remove"],
      render: () => <DevicesPageSlot />,
    }),
    registerService(() => <RefusedCredentialWatcher core={core} />),
    registerService(() => <AccessRenewalWatcher core={core} />),
  ];
  return () => {
    for (const remove of removers.reverse()) remove();
  };
}
