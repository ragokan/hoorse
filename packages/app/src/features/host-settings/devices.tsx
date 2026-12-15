// Settings › Host › Devices (devices/devices-page.tsx) over core's `host.devices`, and its row copy
// (model/connected-clients.ts): the clients connected to the host now, live, and what each may do. This device first, then the others, with CLI and MCP clients
// folded into one row; a row opens to its permissions, device, connection and when it connected. An offline
// host or a connection without daemon.read says why instead.
import { cleanup, effect, signal, View, type JSX } from "nsh";
import type { ConnectedClient } from "@hoorse/protocol/connected-clients";
import {
  clientHint,
  clientTitle,
  type ConnectedClientsState,
  describeClientDevice,
  describeClientRoute,
  describeTimeAgo,
  groupClients,
  type HostStore,
  nowMinute,
  summarizePermissions,
} from "../../core";
import { cx, Icon, Pressable, SettingsCard, SettingsRow, SettingsSection, StatusBadge, UiText } from "../../ui";
import { SettingsInfoTip } from "../hosts/pages";
import { useHost } from "./shared";

// ---- the page -----------------------------------------------------------------------------------

export function DevicesPage(props: { hostId?: string }) {
  const host = useHost(props.hostId);
  return <If when={host()}>{(current) => <HostDevices host={current()} />}</If>;
}

function HostDevices(props: { host: HostStore }) {
  // host.devices subscribes while the page holds it, online and listing; after a reconnect it reads Loading
  // until the new snapshot.
  effect(() => cleanup(props.host.devices.retain()));
  const state = () => props.host.devices.clients();
  const waiting = (): JSX.Element | null => hostBody(props.host) ?? listBody(state());
  return (
    <View testID="devices-page">
      <If
        when={!waiting() && state().status === "ready"}
        else={
          <SettingsSection title="Connected clients" testID="devices-connected-clients-section">
            <SettingsCard testID="devices-connected-clients">{waiting()}</SettingsCard>
          </SettingsSection>
        }
      >
        <ClientSections clients={readyClients(state())} />
      </If>
    </View>
  );
}

function readyClients(state: ConnectedClientsState): readonly ConnectedClient[] {
  return state.status === "ready" ? state.clients : [];
}

/** Why the host lists nothing yet, or null once it can list its clients. */
function hostBody(host: HostStore): JSX.Element | null {
  const status = host.link.status();
  if (status === "connecting") return <SettingsRow label="Connecting…" testID="devices-host-connecting" />;
  if (status !== "online")
    return (
      <SettingsRow
        label={status === "offline" || status === "idle" ? "Host is offline" : "Host isn't connected"}
        hint="Connected clients show while this host is online"
      />
    );
  const list = host.devices.listable();
  if (list === "unknown") return <SettingsRow label="Loading connected clients…" />;
  if (list === "unreadable") return <SettingsRow label="This connection can't list clients" hint="It needs the daemon.read permission" />;
  return null;
}

/** Loading or a failure, or null once the list has arrived. */
function listBody(state: ConnectedClientsState): JSX.Element | null {
  if (state.status === "loading") return <SettingsRow label="Loading connected clients…" />;
  if (state.status === "error") return <SettingsRow label="Couldn't load connected clients" error={state.message} />;
  return null;
}

export const OTHER_CLIENTS_INFO =
  "Other clients connected to this host now, with the permissions each connection has. Names and devices are what each client says about itself, so this is not an access audit. A client that drops stays listed for a short while in case it comes back.";

/** This device's own card above everyone else's: its place, not any text, says which row is this device. */
function ClientSections(props: { clients: readonly ConnectedClient[] }) {
  const groups = () => groupClients(props.clients);
  return (
    <>
      <If when={groups().thisDevice.length > 0}>
        <SettingsSection title="This device" testID="devices-this-device-section">
          <SettingsCard testID="devices-this-device">
            <Each of={groups().thisDevice} key={(client) => client.id}>
              {(client, index) => <ConnectedClientRow client={client()} first={index() === 0} />}
            </Each>
          </SettingsCard>
        </SettingsSection>
      </If>
      <SettingsSection
        title="Other clients"
        info={<SettingsInfoTip title="Other clients" info={OTHER_CLIENTS_INFO} />}
        testID="devices-other-clients-section"
      >
        <SettingsCard testID="devices-other-clients">
          <If when={groups().others.length + groups().tools.length > 0} else={<SettingsRow label="No other clients" />}>
            <Each of={groups().others} key={(client) => client.id}>
              {(client, index) => <ConnectedClientRow client={client()} first={index() === 0} />}
            </Each>
            <If when={groups().tools.length > 0}>
              <ToolClientsRow clients={groups().tools} first={groups().others.length === 0} />
            </If>
          </If>
        </SettingsCard>
      </SettingsSection>
    </>
  );
}

/** The leading dot: `status-dot-success` while a socket is open; a neutral ring while it is away (a suspended phone isn't a fault). */
function LiveDot(props: { live: boolean }) {
  return (
    <View class="size-4 items-center justify-center">
      <View class={cx("size-2 rounded-full", props.live ? "bg-status-dot-success" : "border-[1.5px] border-foreground/30")} />
    </View>
  );
}

const ROW_CLASS = "flex-row items-center gap-3 px-4 py-3";

function ConnectedClientRow(props: { client: ConnectedClient; first: boolean }) {
  const expanded = signal(false);
  const live = () => props.client.sockets > 0;
  const summary = () => summarizePermissions(props.client.permissions);
  return (
    <View class={props.first ? undefined : "border-t border-border"} testID={`devices-client-${props.client.id}`}>
      <Pressable
        expanded={expanded()}
        accessibilityLabel={[props.client.current ? "This device" : null, clientTitle(props.client), live() ? null : "disconnected", summary()]
          .filter(Boolean)
          .join(", ")}
        onPress={() => expanded.set(!expanded())}
        highlight="surface2"
        class={ROW_CLASS}
        testID={`devices-client-toggle-${props.client.id}`}
      >
        <LiveDot live={live()} />
        <View class="min-w-0 flex-1">
          <UiText size="base" numberOfLines={1}>
            {clientTitle(props.client)}
          </UiText>
          <UiText size="sm" color="foreground-muted" class="mt-1" numberOfLines={1}>
            {clientHint(props.client)}
          </UiText>
        </View>
        <StatusBadge label={summary()} variant="muted" />
        <Icon name={expanded() ? "chevron-down" : "chevron-right"} size="sm" color="foreground-muted" />
      </Pressable>
      <If when={expanded()}>
        <ClientDetails client={props.client} />
      </If>
    </View>
  );
}

/** CLI and MCP connections, such as `hoorse` commands, folded into one row that opens to each. */
function ToolClientsRow(props: { clients: ConnectedClient[]; first: boolean }) {
  const expanded = signal(false);
  const live = () => props.clients.some((client) => client.sockets > 0);
  const count = () => (props.clients.length === 1 ? "1 connection" : `${props.clients.length} connections`);
  return (
    <View class={props.first ? undefined : "border-t border-border"} testID="devices-tool-clients">
      <Pressable
        expanded={expanded()}
        accessibilityLabel={`CLI and MCP clients, ${count()}`}
        onPress={() => expanded.set(!expanded())}
        highlight="surface2"
        class={ROW_CLASS}
        testID="devices-tool-clients-toggle"
      >
        <LiveDot live={live()} />
        <View class="min-w-0 flex-1">
          <UiText size="base" numberOfLines={1}>
            CLI and MCP clients
          </UiText>
          <UiText size="sm" color="foreground-muted" class="mt-1" numberOfLines={1}>
            {count()}
          </UiText>
        </View>
        <Icon name={expanded() ? "chevron-down" : "chevron-right"} size="sm" color="foreground-muted" />
      </Pressable>
      <If when={expanded()}>
        <Each of={props.clients} key={(client) => client.id}>
          {(client) => (
            <View class="border-t border-border pl-4">
              <ConnectedClientRow client={client()} first />
            </View>
          )}
        </Each>
      </If>
    </View>
  );
}

function ClientDetails(props: { client: ConnectedClient }) {
  const since = () => describeTimeAgo(new Date(props.client.connectedAt), nowMinute()).label;
  const live = () => props.client.sockets > 0;
  return (
    // Indented past the dot: 16 + 16 + 12.
    <View class="gap-2 pb-3 pr-4" style={{ paddingLeft: 44 }} testID={`devices-client-details-${props.client.id}`}>
      <Detail label="Permissions">
        <View class="flex-row flex-wrap gap-1.5">
          <If when={props.client.permissions.length > 0} else={<UiText size="sm">None</UiText>}>
            <Each of={props.client.permissions as string[]}>{(permission) => <StatusBadge label={permission()} variant="muted" />}</Each>
          </If>
        </View>
      </Detail>
      <Detail label="Device">
        <UiText size="sm">{describeClientDevice(props.client)}</UiText>
      </Detail>
      <Detail label="Connection">
        <UiText size="sm">{describeClientRoute(props.client)}</UiText>
      </Detail>
      <Detail label={live() ? "Connected" : "Disconnected"}>
        <UiText size="sm">{live() ? since() : `Connected ${since()}; waiting for it to reconnect`}</UiText>
      </Detail>
    </View>
  );
}

/** A label keeps its whole width (min 96); at a large font scale the value wraps under it. */
function Detail(props: { label: string; children?: JSX.Element }) {
  return (
    <View class="flex-row flex-wrap items-start gap-x-3 gap-y-1">
      <UiText size="sm" color="foreground-muted" class="shrink-0" style={{ minWidth: 96 }} numberOfLines={1}>
        {props.label}
      </UiText>
      <View class="min-w-0 shrink grow basis-[160px]">{props.children}</View>
    </View>
  );
}
