// The hosts feature: Settings › Saved hosts (list, local daemon) and a host's page (its status, addresses, name,
// color and badge kept on this device by core's HostRegistry, its OpenCode service and daemon, and removal), and
// the add host flow.
// `registerHostsFeature()` registers the "hosts" page and the shell's `hosts.open` (host-picker.tsx);
// src/features/index.ts calls it once at startup.
import { trustme } from "#trustme";
import { isDesktop, landingRoute, navigate, registerAction, registerSettingsPage, route, settingsPage } from "../../app";
import { CoreContext } from "../../core";
import { openAddHost } from "./add-host";
import { addHostFromSettings, openDeviceHost, returnAfterHostRemoval } from "../settings/frame";
import { LocalDaemonSection } from "../system/local-daemon/LocalDaemonSection";
import { localDaemonAvailable } from "../system/local-daemon/local-daemon-native";
import { useLocalDaemonServerId } from "../system/local-daemon/use-is-local-daemon";
import { OpenCodeServiceSection } from "../host-settings/opencode-section";
import { DeviceHostPage, DeviceHostsSection } from "./pages";
import { registerHostsSurface } from "./host-picker";

export { AddHostDialogs, openAddHost, closeAddHost } from "./add-host";
export { configureHostProber, HostProbeError, HostSaveError, probeAndUpsertDirectConnection, type HostProber } from "./probe";
export { HostStatusDot } from "./HostStatusDot";
export { activeConnectionLabel, closeHostsSurface, HostsSurface, openHostsSurface } from "./host-picker";
export { HostBadge, DeviceHostPage, DeviceHostsSection, renameHost, setClientVersionForCompare, SettingsInfoTip } from "./pages";
/** Host appearance is core's now (`core.registry.appearance(id)`, `setHostColor`, `setHostBadgeDisplay`). */
export { resolveHostBadgeDisplay, type HostAppearance, type HostBadgeDisplay, type HostColor } from "../../core";
export { hostLabel, hostAddress, sortedHosts, formatConnectionStatus } from "./model";

/** Saved hosts: the list, local daemon and local OpenCode status; with a host, that host's page. */
export function SavedHostsPage(props: { hostId?: string }) {
  const core = CoreContext();
  // The local daemon's OpenCode service, under Local daemon.
  const localServerId = useLocalDaemonServerId(core);
  const hostsForLocalService = () => {
    const serverId = localServerId();
    const host = serverId ? core?.hosts().find((entry) => entry.serverId() === serverId) : undefined;
    return host ? [host] : [];
  };
  return (
    <If
      when={props.hostId}
      else={
        <>
          <DeviceHostsSection onSelectHost={openDeviceHost} onAddHost={addHostFromSettings} />
          {/* Only the desktop app runs a local daemon (`isDesktopApp`): the Mac app with its nshm. */}
          <If when={isDesktop && core && localDaemonAvailable()}>
            <LocalDaemonSection />
            <Each of={hostsForLocalService()} key={(host) => host.id}>
              {(host) => <OpenCodeServiceSection host={host()} />}
            </Each>
          </If>
        </>
      }
    >
      <DeviceHostPage
        hostId={props.hostId!}
        onBack={() => navigate({ kind: "settings", page: "hosts" }, { replace: true })}
        onHostRemoved={returnAfterHostRemoval}
      />
    </If>
  );
}

let removers: (() => void)[] | null = null;

/**
 * Registers Settings › Saved hosts and the shell's `hosts.open` (the host picker against the sidebar's Hosts
 * button, the Hosts sheet from the Command Center).
 */
export function registerHostsFeature(build: object | null = trustme): () => void {
  // A Trustme app has one server of its own: no Saved hosts page, host picker or Direct connection (src/trustme/connect).
  if (build) return () => {};
  if (!removers) {
    const base = settingsPage("hosts");
    removers = [
      ...(base
        ? [registerSettingsPage({ ...base, render: (props) => <SavedHostsPage hostId={props.hostId} /> })]
        : []),
      registerHostsSurface(),
      registerAction({
        id: "hosts.add.direct",
        title: "Direct connection",
        when: () => route().kind === "welcome",
        run: () => openAddHost({ onAdded: (hostId) => navigate(landingRoute(hostId), { replace: true }) }),
      }),
    ];
  }
  return () => {
    for (const remove of (removers ?? []).reverse()) remove();
    removers = null;
  };
}
