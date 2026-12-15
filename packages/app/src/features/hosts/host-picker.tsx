// The hosts surface (navigation/surface-actions-host.tsx `NavigationSurfaces`, components/hosts/host-picker.tsx):
// the shell's `hosts.open`. From the sidebar's Hosts button (`ctx.anchor`) it is the host picker against the
// button (`desktopPlacement="top-start"`, min width 240): each host, local first, with its status dot, the
// connection it uses and a settings button, then Add host; a search row past 10 hosts. Choosing a host, or
// its settings button, opens its host settings. Without an anchor (the Command Center) it is the "Hosts"
// sheet: a row per host (dot, label, serverId) and Add host.
import { signal, untracked, View } from "nsh";
import { CoreContext, type ActiveConnection, type HostStore } from "../../core";
import { isCompact, navigate, registerAction, registerOverlay, type ActionAnchor } from "../../app";
import { Button, ComboboxPopover, Dialog, HostDot, Icon, Pressable, UiText, type ComboboxOption } from "../../ui";
import { openAddHost } from "./add-host";
import { hostLabel, sortedHosts } from "./model";

/** host-picker.tsx: the search row shows past this many hosts. */
const SEARCHABLE_THRESHOLD = 10;
/** host-picker-constants.ts `ADD_HOST_OPTION_ID`. */
export const ADD_HOST_OPTION = "__add_host__";
interface HostsRequest {
  anchor: ActionAnchor | null;
}

const request = signal<HostsRequest | null>(null);
/** What the sheet runs once it has gone (Add host opens its dialog then). */
let afterSheet: (() => void) | null = null;

/** `openHosts(anchorRef?)`: the picker against `anchor`, else the Hosts sheet. */
export function openHostsSurface(anchor?: ActionAnchor): void {
  request.set({ anchor: anchor ?? null });
}

export function closeHostsSurface(): void {
  request.set(null);
}


/** The host's page under Settings › Saved hosts. */
function openHostSettings(hostId: string): void {
  closeHostsSurface();
  navigate({ kind: "settings", page: "hosts", hostId });
}

// Standard secure/plain web ports carry no information in the host display, so "example.test:443" reads as
// "example.test" while "127.0.0.1:3737" is kept.
function formatConnectionEndpoint(endpoint: string): string {
  return endpoint.replace(/:(?:443|80)$/, "");
}

/** formatActiveConnectionLabel: a socket reads "Local"; TCP shows the address in use (Remote SSH is gone). */
export function activeConnectionLabel(connection: ActiveConnection): string {
  return connection.type === "directSocket" ? "Local" : formatConnectionEndpoint(connection.endpoint);
}

/** retryOfflineHosts("hosts_view"): an offline or failed host connects again now (HostPicker, on opening). */
export function retryOfflineHosts(hosts: readonly HostStore[]): void {
  for (const host of hosts) {
    const status = host.link.status();
    if (status === "offline" || status === "error") host.link.retry();
  }
}

/**
 * HostPickerOption's `trailingAction` (`settingsAction`): the settings glyph (14 pt, muted) filling the box the
 * combobox floats beside the row (flex 1, 8 pt before the glyph and 12 after, the row's full height).
 */
function HostSettingsAction(props: { host: HostStore }) {
  return (
    <Pressable
      role="button"
      accessibilityLabel={`Open ${hostLabel(props.host)} settings`}
      onPress={() => openHostSettings(props.host.id)}
      class="flex-1 justify-center pl-2 pr-3"
      testID={`sidebar-host-settings-${props.host.id}`}
    >
      <Icon name="settings" size="sm" color="foreground-muted" />
    </Pressable>
  );
}

/**
 * HostPickerOption (`showActiveConnection`): the status dot, the label and the connection in use (none
 * while not connected); with `settingsButton`, the settings button (`onOpenHostSettings`).
 */
export function hostPickerOption(host: HostStore, options: { testID: string; settingsButton?: boolean }): ComboboxOption {
  const connection = host.activeConnection();
  return {
    value: host.id,
    label: hostLabel(host),
    description: connection ? activeConnectionLabel(connection) : undefined,
    leading: <HostDot host={host} />,
    trailingAction: options.settingsButton ? <HostSettingsAction host={host} /> : undefined,
    testID: options.testID,
  };
}

/** SystemHostPickerOption "add": a 14 pt muted plus and "Add host". */
export function addHostPickerOption(testID: string): ComboboxOption {
  return { value: ADD_HOST_OPTION, label: "Add host", leading: <Icon name="plus" size="sm" color="foreground-muted" />, testID };
}

/** The picker against the Hosts button, kept above it (the source's `desktopPlacement="top-start"`). */
function AnchoredHostPicker(props: { anchor: ActionAnchor; hosts: readonly HostStore[] }) {
  // Untracked as a whole: `retry` writes the status it reads, which must not remake the picker.
  untracked(() => retryOfflineHosts(props.hosts));
  return (
    <ComboboxPopover
      anchor={props.anchor}
      open
      onOpenChange={(open) => {
        if (!open) closeHostsSurface();
      }}
      options={[
        ...props.hosts.map((host) => hostPickerOption(host, { testID: `sidebar-host-row-${host.id}`, settingsButton: true })),
        addHostPickerOption("sidebar-host-add"),
      ]}
      value=""
      onSelect={(value) => {
        if (value === ADD_HOST_OPTION) {
          closeHostsSurface();
          openAddHost();
        } else openHostSettings(value);
      }}
      title="Host"
      searchable={props.hosts.length > SEARCHABLE_THRESHOLD}
      searchPlaceholder="Search hosts"
      touchRows={isCompact()}
      placement="top"
      align="start"
      flip={false}
      minWidth={240}
      animation="none"
      testID="sidebar-host-picker"
    />
  );
}

/** NavigationHostRow: the dot, the label (`base`) over the serverId (`sm` muted); row 12 pt padding, gap 12, radius 6. */
function NavigationHostRow(props: { host: HostStore }) {
  return (
    <Pressable
      onPress={() => openHostSettings(props.host.id)}
      class="flex-row items-center gap-3 rounded-md p-3"
      testID={`navigation-host-${props.host.id}`}
    >
      <HostDot host={props.host} />
      <View class="min-w-0 flex-1">
        <UiText size="base">{hostLabel(props.host)}</UiText>
        <UiText size="sm" color="foreground-muted">
          {props.host.serverId() ?? props.host.id}
        </UiText>
      </View>
    </Pressable>
  );
}

/** The Hosts sheet (AdaptiveModalSheet, desktop max width 480): the hosts, 8 apart inside 16 pt, then Add host. */
function HostsSheet(props: { open: boolean; hosts: readonly HostStore[] }) {
  return (
    <Dialog
      open={props.open}
      onClose={closeHostsSurface}
      onDismiss={() => {
        const next = afterSheet;
        afterSheet = null;
        next?.();
      }}
      title="Hosts"
      maxWidth={480}
      testID="navigation-hosts-sheet"
    >
      <View class="gap-2 p-4">
        <Each of={[...props.hosts]} key={(host) => host.id}>
          {(host) => <NavigationHostRow host={host()} />}
        </Each>
        <Button
          variant="secondary"
          onPress={() => {
            afterSheet = openAddHost;
            closeHostsSurface();
          }}
          testID="navigation-hosts-add"
        >
          Add host
        </Button>
      </View>
    </Dialog>
  );
}

/** Rendered once as an overlay registration: the picker while anchored, the sheet otherwise. */
export function HostsSurface() {
  const core = CoreContext();
  const hosts = () => sortedHosts(core);
  const anchor = () => request()?.anchor ?? null;
  return (
    <>
      <If when={anchor()}>
        <Each of={[anchor()!]} key={(a) => a}>
          {(a) => <AnchoredHostPicker anchor={a()} hosts={hosts()} />}
        </Each>
      </If>
      <HostsSheet open={request() !== null && anchor() === null} hosts={hosts()} />
    </>
  );
}

/** Registers `hosts.open` and the surface; returns a remover. */
export function registerHostsSurface(): () => void {
  const removeAction = registerAction({
    id: "hosts.open",
    run: (context) => {
      const anchor = context.anchor;
      // Overlay excludes the anchor view from outside presses. Its button toggles the current request.
      if (anchor && untracked(request)?.anchor === anchor) closeHostsSurface();
      else openHostsSurface(anchor);
    },
  });
  const removeOverlay = registerOverlay(() => <HostsSurface />);
  return () => {
    removeAction();
    removeOverlay();
    request.set(null);
  };
}
