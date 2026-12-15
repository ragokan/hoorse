// Settings › Saved hosts (screens/settings/device-hosts-page.tsx DeviceHostsSection) and one host's page
// on this device (DeviceHostPage: addresses, appearance, "On the host", Danger zone), over core's
// HostRegistry: names, colors and badges are kept on this device by the registry (`renameHost`,
// `setHostColor`, `setHostBadgeDisplay`), and any host can be removed (`removeHost`, the local one too).
import { signal, untracked, View } from "nsh";
import {
  type ActiveConnection,
  CoreContext,
  formatRouteAddress,
  HOST_BADGE_DISPLAY_LABELS,
  HOST_BADGE_DISPLAYS,
  HOST_COLOR_LABELS,
  HOST_COLORS,
  resolveHostBadgeDisplay,
  type Core,
  type HostBadgeDisplay,
  type HostColor,
  type HostStore,
} from "../../core";
import { hostOverview, retainWhileMounted } from "../../core/ext";
import { Alert, Button, BUTTON_HEIGHT, ColorSwatch, confirmDialog, cx, DropdownTrigger, FormDialog, Icon, type IconName, Menu, MenuItem, Pressable, RenameDialog, SettingsCard, SettingsRow, SettingsSection, slopAtLeast, StatusBadge, type StatusBadgeVariant, TooltipContent, UiText, verticalHitSlop } from "../../ui";
import { isCompact, isNative } from "../../app";
import { revokePushNotifications } from "../push";
import { PlainRow } from "../host-settings/shared";
import { OpenCodeServiceSection } from "../host-settings/opencode-section";
import { HostStatusDot } from "./HostStatusDot";
import { formatConnectionStatus, hostAddress, hostConnectionStatus, hostLabel, hostVersionStatus, isLocalHost, passwordRequired, sortedHosts, VERSION_MISMATCH } from "./model";
import { activeRouteIndexOf, routesOf } from "./routes";
import { HostRoutesSection } from "./routes-section";

export { VERSION_MISMATCH, setClientVersionForCompare, passwordRequired } from "./model";
export const HOSTS_INFO = "The hosts this device connects to. Their addresses, names, colors and badges are saved on this device only.";

/** The address this device saved for the host (formatHostAddress): host:port, as the picker shows it. */
export function formatHostAddress(host: HostStore): string {
  return hostPasswordAddress(host);
}

/** formatHostRowAddress: the primary address, and that the session is on a backup when it is. */
export function formatHostRowAddress(host: HostStore): string {
  const address = formatHostAddress(host);
  const viaBackup = host.link.status() === "online" && (activeRouteIndexOf(host) ?? 0) > 0;
  return viaBackup ? `${address} · via backup` : address;
}

/** host-connection-error.tsx `passwordAddress`: where to re-add the host (the primary's host:port, the local socket's address). */
/** The primary route as Settings names it (formatRouteAddress), or the saved address before one is found. */
function primaryAddress(host: HostStore): string {
  if (host.entry().kind === "local") return hostAddress(host.entry().url);
  const primary = routesOf(host)[0];
  return primary ? formatRouteAddress(primary) : hostAddress(host.entry().url);
}

export function hostPasswordAddress(host: HostStore): string {
  if (host.entry().kind === "local") return hostAddress(host.entry().url);
  return routesOf(host)[0]?.endpoint ?? hostAddress(host.entry().url);
}

/** settings-info-tip.tsx: a 14 pt muted info glyph opening a tooltip. */
export function SettingsInfoTip(props: { title: string; info: string; testID?: string }) {
  const open = signal(false);
  return (
    <Pressable
      accessibilityLabel={`About ${props.title}`}
      hitSlop={slopAtLeast(22, 8)}
      testID={props.testID}
      class="-ml-1 p-1"
      onPress={isNative ? () => open.set(!open()) : undefined}
      tooltip={
        <TooltipContent placement="top" align="start" offset={8} open={isNative ? open() : undefined} onOpenChange={isNative ? open.set : undefined}>
          <UiText leading="base">{props.info}</UiText>
        </TooltipContent>
      }
    >
      <Icon name="info" size="sm" color="foreground-muted" />
    </Pressable>
  );
}

// ---- Saved hosts ------------------------------------------------------------------------------

function DeviceHostRow(props: { host: HostStore; first: boolean; onSelect: (id: string) => void }) {
  const versionStatus = () => hostVersionStatus(props.host);
  const mismatch = () => versionStatus().isMismatch;
  const statusText = () => versionStatus().text;
  const label = () => [hostLabel(props.host), statusText(), mismatch() ? VERSION_MISMATCH : null].filter(Boolean).join(", ");
  return (
    <View
      role="button"
      focusable
      accessibilityLabel={label()}
      testID={`settings-hosts-row-${props.host.id}`}
      class={cx("flex-row items-center gap-3 p-4 active:bg-surface2", !props.first && "border-t border-border")}
      onPress={() => props.onSelect(props.host.id)}
    >
      <View class="size-4 items-center justify-center">
        <HostStatusDot host={props.host} />
      </View>
      <View class="min-w-0 flex-1 gap-1">
        <UiText size="base" numberOfLines={1}>
          {hostLabel(props.host)}
        </UiText>
        <UiText size="sm" color="foreground-muted" numberOfLines={1} testID={`settings-hosts-row-address-${props.host.id}`}>
          {formatHostRowAddress(props.host)}
        </UiText>
        <If when={mismatch()}>
          <UiText size="sm" color="foreground-muted" testID={`settings-hosts-row-mismatch-${props.host.id}`}>
            {VERSION_MISMATCH}
          </UiText>
        </If>
      </View>
      <UiText
        size="sm"
        color={passwordRequired(props.host) ? "destructive-text" : mismatch() ? "palette-amber-500" : "foreground-muted"}
        class="shrink-0"
        numberOfLines={1}
        testID={`settings-hosts-row-status-${props.host.id}`}
      >
        {statusText()}
      </UiText>
      <Icon name="chevron-right" size="sm" color="foreground-muted" />
    </View>
  );
}

export function DeviceHostsSection(props: { onSelectHost: (id: string) => void; onAddHost: () => void }) {
  const core = CoreContext();
  const hosts = () => sortedHosts(core);
  // Seeing the list retries hosts that are off (retryOfflineHosts("hosts_view")).
  for (const host of untracked(hosts)) {
    const status = host.link.status();
    if (status === "offline" || status === "idle") host.link.retry();
  }
  // Compact: a full-width md button under the list (styles.compactAdd) instead of the header's sm one.
  const addHost = () => (
    <Button variant="outline" size={isCompact() ? "md" : "sm"} leftIcon="plus" testID="settings-hosts-add" onPress={() => props.onAddHost()}>
      Add host
    </Button>
  );
  return (
    <SettingsSection
      title="Hosts"
      info={<SettingsInfoTip title="Hosts" info={HOSTS_INFO} testID="settings-hosts-info" />}
      trailing={isCompact() ? undefined : addHost()}
      testID="settings-hosts"
    >
      <SettingsCard testID="settings-hosts-list">
        <If
          when={hosts().length > 0}
          else={
            <View class="p-4">
              <UiText size="base" color="foreground-muted">
                No saved hosts
              </UiText>
            </View>
          }
        >
          <Each of={hosts()} key={(host) => host.id}>
            {(host, index) => <DeviceHostRow host={host()} first={index() === 0} onSelect={props.onSelectHost} />}
          </Each>
        </If>
      </SettingsCard>
      <If when={isCompact()}>
        <View class="mt-3">{addHost()}</View>
      </If>
    </SettingsSection>
  );
}

// ---- one host --------------------------------------------------------------------------------

// The host's status and the daemon (host-page.tsx HostSettingsPage, merged here from Overview): the identity
// badges, the OpenCode service and a restart. Shown on the host's page beside this device's settings.
const STATUS_VARIANT: Record<ReturnType<typeof hostConnectionStatus>, StatusBadgeVariant> = {
  online: "success",
  // A host that hasn't answered yet is often just asleep or off; that is not a fault.
  connecting: "muted",
  error: "error",
  offline: "muted",
};

/** formatDaemonVersionBadge: "0.8.16" → "v0.8.16". */
function formatDaemonVersionBadge(version: string | null | undefined): string | null {
  const trimmed = version?.trim();
  if (!trimmed) return null;
  return trimmed.startsWith("v") ? trimmed : `v${trimmed}`;
}

/**
 * formatActiveConnectionBadge over core's `activeConnection()`: a session on a backup reads "via backup <address>"
 * with a globe, a socket "Local", TCP its endpoint.
 */
function activeConnectionBadge(connection: ActiveConnection | null, viaBackup = false): { icon: IconName; text: string } | null {
  if (!connection) return null;
  if (viaBackup) return { icon: "globe", text: `via backup ${connection.display.replace(/:(?:443|80)$/, "")}` };
  if (connection.type === "directSocket") return { icon: "monitor", text: "Local" };
  return { icon: "monitor", text: connection.display };
}

function BadgePill(props: { text: string; icon?: IconName }) {
  return (
    <View class="max-w-[200px] flex-row items-center gap-1.5 rounded-full border border-transparent bg-surface3 px-2 py-1">
      <If when={props.icon}>
        <Icon name={props.icon!} size="sm" color="foreground-secondary" />
      </If>
      <UiText size="sm" color="foreground-secondary" numberOfLines={1} class="shrink">
        {props.text}
      </UiText>
    </View>
  );
}

function HostStatusBadges(props: { host: HostStore }) {
  const status = () => hostConnectionStatus(props.host.link.status());
  const version = () => formatDaemonVersionBadge(props.host.link.serverInfo()?.version);
  const viaBackup = () => status() === "online" && (activeRouteIndexOf(props.host) ?? 0) > 0;
  return (
    <View class="mb-6 flex-row flex-wrap items-center gap-1" testID="host-page-identity">
      <StatusBadge label={formatConnectionStatus(status())} variant={STATUS_VARIANT[status()]} />
      <If when={activeConnectionBadge(props.host.activeConnection(), viaBackup())}>{(badge) => <BadgePill icon={badge().icon} text={badge().text} />}</If>
      <If when={version()}>{(text) => <BadgePill text={text()} />}</If>
    </View>
  );
}

function RestartDaemonCard(props: { host: HostStore }) {
  const overview = retainWhileMounted(hostOverview(props.host));
  const disabled = () => overview.daemonRestarting() || !props.host.connected();
  const restart = () => {
    void confirmDialog({
      title: `Restart ${hostLabel(props.host)}`,
      message: "This will restart the daemon. The app reconnects automatically.",
      confirmLabel: "Restart",
      cancelLabel: "Cancel",
    }).then((confirmed) => {
      if (!confirmed) return;
      // The failure lands in daemonRestartError and stays in the card.
      overview.restartDaemon().catch(() => {});
    });
  };
  return (
    <SettingsCard testID="host-page-restart-card">
      <PlainRow title="Restart daemon" hint="Restarts the daemon process. The app will reconnect automatically">
        <Button variant="outline" size="sm" leftIcon="rotate-cw" onPress={restart} disabled={disabled()} hitSlop={verticalHitSlop(BUTTON_HEIGHT.sm)} testID="host-page-restart-button">
          {overview.daemonRestarting() ? "Restarting..." : "Restart"}
        </Button>
      </PlainRow>
      <If when={overview.daemonRestartError()}>
        <View class="mx-4 mb-4">
          <Alert size="sm" variant="error" title="Error" description={overview.daemonRestartError() ?? ""} testID="host-page-restart-error" />
        </View>
      </If>
    </SettingsCard>
  );
}


/**
 * host-connection-error.tsx: the connection's error (getHostConnectionAlert: the last error while the
 * status is "error") and, after an auth failure, how to give the password again.
 */
function HostConnectionError(props: { host: HostStore }) {
  const needsPassword = () => passwordRequired(props.host);
  const error = () => (props.host.link.status() === "error" ? props.host.link.error()?.trim() || null : null);
  return (
    <If when={error() || needsPassword()}>
      <View class="mb-6">
        <Alert
          size="sm"
          variant="error"
          title={error() ?? "The connection needs a password"}
          description={
            needsPassword() ? `Re-add ${hostPasswordAddress(props.host)} using Add host, and enter its password. The host label will be kept.` : undefined
          }
          testID="host-connection-error"
        />
      </View>
    </If>
  );
}

const COLOR_LABELS = HOST_COLOR_LABELS;
const BADGE_LABELS = HOST_BADGE_DISPLAY_LABELS;
/** A host colour as the shared swatch's colour: "none" is the empty Default disc. */
const swatchColor = (color: HostColor) => (color === "none" ? null : color);

/** hosts/host-badge.tsx: the name (`sm` book, its tight line) or a 12 pt server glyph, in the host's color. */
export function HostBadge(props: { hostId: string; label: string; color: HostColor; showLabel: boolean }) {
  const colorClass = () => (props.color === "none" ? "text-foreground-muted" : `text-identity-fg-${props.color}`);
  return (
    <View class="shrink flex-row items-center" style={{ minWidth: props.showLabel ? 16 : 12 }} testID={`host-badge-${props.hostId}`} accessibilityLabel={props.label}>
      <If
        when={props.showLabel}
        else={<Icon name="server" size={12} color={props.color === "none" ? "foreground-muted" : (`identity-fg-${props.color}` as never)} />}
      >
        <UiText size="sm" weight="book" leading="tight-sm" class={cx("min-w-0 shrink", colorClass())} numberOfLines={1}>
          {props.label}
        </UiText>
      </If>
    </View>
  );
}

/** Renames a host on this device (the registry keeps a remote's label with it, the local host's with its appearance). */
export async function renameHost(core: Core, host: HostStore, label: string): Promise<void> {
  const next = label.trim();
  if (next === hostLabel(host).trim()) return;
  await core.registry.renameHost(host.id, next);
}

function HostAppearanceSection(props: { host: HostStore; core: Core }) {
  const editing = signal(false);
  const appearance = () => props.core.registry.appearance(props.host.id);
  const badgeDisplay = (): HostBadgeDisplay =>
    resolveHostBadgeDisplay({ appearance: appearance(), isLocalHost: isLocalHost(props.host) }) ?? "hidden";
  const update = (write: Promise<void>) => void write.catch(() => {});
  return (
    <SettingsSection title="Appearance" testID="host-appearance">
      <SettingsCard>
        <SettingsRow label="Name">
          <View class="shrink flex-row items-center gap-2">
            <UiText size="base" color="foreground-muted" class="shrink" numberOfLines={1} testID="host-page-label">
              {hostLabel(props.host)}
            </UiText>
            <Pressable accessibilityLabel="Edit label" hitSlop={slopAtLeast(22, 8)} testID="host-page-label-edit-button" class="rounded-md p-1" onPress={() => editing.set(true)}>
              <Icon name="pencil" size="sm" color="foreground-muted" />
            </Pressable>
          </View>
        </SettingsRow>
        <SettingsRow label="Color" stackOnCompact>
          <Menu
            align="end"
            width={200}
            trigger={
              <View accessibilityLabel={`Color: ${COLOR_LABELS[appearance().color]}`} testID="host-appearance-color">
                <DropdownTrigger label={COLOR_LABELS[appearance().color]} leading={<ColorSwatch color={swatchColor(appearance().color)} />} />
              </View>
            }
          >
            <Each of={HOST_COLORS as HostColor[]}>
              {(color) => (
                <MenuItem
                  label={COLOR_LABELS[color()]}
                  leading={<ColorSwatch color={swatchColor(color())} />}
                  selected={appearance().color === color()}
                  testID={`host-appearance-color-${color()}`}
                  onSelect={() => update(props.core.registry.setHostColor(props.host.id, color()))}
                />
              )}
            </Each>
          </Menu>
        </SettingsRow>
        <SettingsRow label="Sidebar badge" stackOnCompact>
          <Menu
            align="end"
            width={200}
            trigger={
              <View accessibilityLabel={`Sidebar badge: ${BADGE_LABELS[badgeDisplay()]}`} testID="host-appearance-badge-display">
                <DropdownTrigger label={BADGE_LABELS[badgeDisplay()]} />
              </View>
            }
          >
            <Each of={HOST_BADGE_DISPLAYS as HostBadgeDisplay[]}>
              {(display) => (
                <MenuItem
                  label={BADGE_LABELS[display()]}
                  selected={badgeDisplay() === display()}
                  testID={`host-appearance-badge-${display()}`}
                  onSelect={() => update(props.core.registry.setHostBadgeDisplay(props.host.id, display()))}
                />
              )}
            </Each>
          </Menu>
        </SettingsRow>
        <View class="items-start gap-1 border-t border-border bg-surface-sidebar px-4 py-3" testID="host-appearance-preview">
          <UiText size="base" color="foreground-muted" class="shrink" numberOfLines={1}>
            my-session
          </UiText>
          <If when={badgeDisplay() !== "hidden"}>
            <HostBadge hostId={props.host.id} label={hostLabel(props.host)} color={appearance().color} showLabel={badgeDisplay() === "name"} />
          </If>
        </View>
      </SettingsCard>
      <RenameDialog
        open={editing()}
        title="Rename host"
        initialValue={hostLabel(props.host)}
        placeholder="My Host"
        submitLabel="Rename"
        onClose={() => editing.set(false)}
        onSubmit={(value) => renameHost(props.core, props.host, value)}
        testID="host-page-rename-modal"
      />
    </SettingsSection>
  );
}

function RemoveHostSection(props: { host: HostStore; core: Core; onRemoved: (hostId: string) => void }) {
  const confirming = signal(false);
  const removing = signal(false);
  const removeError = signal<string | null>(null);
  const confirm = () => {
    removeError.set(null);
    removing.set(true);
    const id = props.host.id;
    // host-runtime removeHost revokes this device's push token on the host. Core closes a removed host's
    // connection, so the revoke goes first (Android only; it never throws).
    void revokePushNotifications(props.core, id)
      .then(() => props.core.registry.removeHost(id))
      .then(() => {
        confirming.set(false);
        props.onRemoved(id);
      })
      .catch((error: unknown) => removeError.set(`Unable to remove host: ${error instanceof Error ? error.message : String(error)}`))
      .finally(() => removing.set(false));
  };
  return (
    <SettingsSection title="Danger zone" testID="host-page-remove-host-card">
      <SettingsCard>
        <SettingsRow label="Remove host" hint="Removes this host and its saved addresses from this device">
          <Button
            variant="outline"
            size="sm"
            accessibilityLabel="Remove"
            hitSlop={verticalHitSlop(BUTTON_HEIGHT.sm)}
            testID="host-page-remove-host-button"
            onPress={() => {
              removeError.set(null);
              confirming.set(true);
            }}
            trailing={
              <>
                <Icon name="trash" size={14} color="destructive-text" />
                <UiText size="base" color="destructive-text">
                  Remove
                </UiText>
              </>
            }
          />
        </SettingsRow>
      </SettingsCard>
      <FormDialog
        open={confirming()}
        title="Remove host"
        onClose={() => confirming.set(false)}
        pending={removing()}
        error={removeError()}
        cancel={{ testID: "remove-host-cancel" }}
        submit={{ label: "Remove", variant: "destructive", onPress: confirm, testID: "remove-host-confirm" }}
        testID="remove-host-confirm-modal"
      >
        <UiText size="base" color="foreground-muted">
          {`Remove ${hostLabel(props.host)} at ${primaryAddress(props.host)}? This cannot be undone.`}
        </UiText>
      </FormDialog>
    </SettingsSection>
  );
}

export function HostNotFound() {
  return (
    <SettingsCard class="items-center p-4" testID="settings-host-not-found">
      <UiText size="base" color="foreground-muted">Host not found</UiText>
    </SettingsCard>
  );
}

export function DeviceHostPage(props: { hostId: string; onBack?: () => void; onHostRemoved: (id: string) => void }) {
  const core = CoreContext();
  const host = () => core?.host(props.hostId) ?? null;
  const initial = untracked(host);
  if (initial && (initial.link.status() === "offline" || initial.link.status() === "idle")) initial.link.retry();
  return (
    <If when={host()} else={<HostNotFound />}>
      <View testID="settings-device-host-page">
        <If when={!isCompact() && props.onBack}>
          <Button
            variant="ghost"
            size="sm"
            leftIcon="arrow-left"
            accessibilityLabel="Back to saved hosts"
            testID="settings-device-host-back"
            class="mb-4 self-start"
            onPress={() => props.onBack?.()}
          >
            Saved hosts
          </Button>
        </If>
        <HostStatusBadges host={host()!} />
        <HostConnectionError host={host()!} />
        <HostRoutesSection host={host()!} />
        <HostAppearanceSection host={host()!} core={core!} />
        <OpenCodeServiceSection host={host()!} />
        <SettingsSection title="Daemon" testID="host-page-daemon">
          <RestartDaemonCard host={host()!} />
        </SettingsSection>
        <RemoveHostSection host={host()!} core={core!} onRemoved={props.onHostRemoved} />
      </View>
    </If>
  );
}
