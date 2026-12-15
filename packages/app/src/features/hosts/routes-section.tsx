// Saved hosts › a host › Addresses (screens/settings/host-routes-section.tsx, backup-route-form.ts): the
// addresses this device reaches the host through, in dial order. The first is the primary; the rest are
// encrypted backups added here. A row shows Connected on the route carrying the session, the host's status on
// the first, "Couldn't verify" or the key-change error, and a backup's Actions (Move up, Remove after a
// confirm). Add backup address is off, with the reason beside it, until a trusted session can vouch for the key;
// its sheet checks the address reaches this host before saving (`Checking...`).
import { batch, signal, View } from "nsh";
import { isNative } from "../../app";
import {
  CoreContext,
  describeBackupRouteFailure,
  e2eeUnavailableIssue,
  formatRouteAddress,
  formatRouteKind,
  type HostRoute,
  hostRoutes,
  type HostStore,
  isEncryptedRoute,
  moveRouteUpIssue,
  pinningRouteIssue,
  readE2eeRouteSupport,
  type RouteKeyFault,
  routeIdAt,
} from "../../core";
import { Button, BUTTON_HEIGHT, confirmDialog, DropdownTrigger, FormDialog, FormField, Menu, MenuItem, SettingsCard, SettingsRow, SettingsSection, StatusBadge, TextField, UiText, verticalHitSlop } from "../../ui";
import { formatConnectionStatus, hostAddress, hostConnectionStatus, hostLabel, passwordRequired } from "./model";
import {
  activeRouteIndexOf,
  addBackupRoute,
  type BackupRouteDraft,
  backupRouteIssues,
  routeHeadersOf,
  routeKeyFaultsOf,
  routesOf,
} from "./routes";
import { SettingsInfoTip } from "./pages";

export const ROUTES_INFO =
  "Hoorse dials the first address at once and each next one up to a second later; the first that answers carries the session. An encrypted address carries it end-to-end to this host's daemon, so the network between sees only ciphertext.";

export const KEY_CHANGED = "The host's key changed. Add this address again to pin the new key.";

/** Why Add backup address is off, or null when it is on. */
export function addBackupBlocker(host: HostStore): string | null {
  const routes = routesOf(host);
  const index = activeRouteIndexOf(host);
  const active = index === null ? undefined : routes[index];
  if (host.link.status() !== "online" || !active) {
    // Offline, a plain LAN first address still says why it could never pin a key.
    return (routes[0] && pinningRouteIssue(routes[0])) ?? "Connect to the host to add an address.";
  }
  const untrusted = pinningRouteIssue(active);
  if (untrusted) return untrusted;
  if (!readE2eeRouteSupport(host.link.serverInfo())) return "Update this host's daemon to add an encrypted backup.";
  return null;
}

/** Why a route can't move up (the route it passes becomes a backup), or null. */
function moveRouteUpIssueOf(host: HostStore, routeId: string): string | null {
  const routed = hostRoutes(host.entry());
  return routed ? moveRouteUpIssue(routed, routeId) : "Already first.";
}

/**
 * A route's status text. Only a refused password or a changed key reads as a fault; the password applies to
 * every route, so the host's status shows once, on the first.
 */
export function routeStatus(host: HostStore, index: number, keyFault: RouteKeyFault | null): { status: string | null; danger: boolean } {
  if (keyFault === "key_changed") return { status: null, danger: false };
  if (keyFault === "unverified") return { status: "Couldn't verify", danger: false };
  const status = hostConnectionStatus(host.link.status());
  if (status === "online" || index > 0) return { status: null, danger: false };
  if (passwordRequired(host)) return { status: "Password needed", danger: true };
  return { status: formatConnectionStatus(status), danger: false };
}

/** A route's address as the host page names it: the local daemon's dialled address, else the route's own. */
function routeAddress(host: HostStore, route: HostRoute): string {
  return host.entry().kind === "local" ? hostAddress(host.entry().url) : formatRouteAddress(route);
}

function RouteRow(props: {
  host: HostStore;
  route: HostRoute;
  index: number;
  busy: boolean;
  error: string | null;
  onMoveUp: (route: HostRoute) => void;
  onRemove: (route: HostRoute) => void;
}) {
  const keyFault = () => routeKeyFaultsOf(props.host).get(routeIdAt(props.index)) ?? null;
  const active = () => activeRouteIndexOf(props.host) === props.index;
  const hint = () =>
    [props.index === 0 ? "Primary" : "Backup", formatRouteKind(props.route), routeHeadersOf(props.host)[props.route.id] ? "Access token" : null]
      .filter(Boolean)
      .join(" · ");
  const status = () => routeStatus(props.host, props.index, keyFault());
  const canMoveUp = () => props.index > 0 && moveRouteUpIssueOf(props.host, props.route.id) === null;
  const address = () => routeAddress(props.host, props.route);
  // A changed key is the one thing to act on, so it is the row's one error line. An encrypted address
  // this device can't dial says so, whatever the host is doing (no device encryption module, or one
  // that failed its self-check); unencrypted addresses keep working.
  const unavailable = () => (isEncryptedRoute(props.route) ? e2eeUnavailableIssue() : null);
  return (
    <SettingsRow
      label={address()}
      hint={hint()}
      error={props.error ?? (keyFault() === "key_changed" ? KEY_CHANGED : unavailable())}
      testID={`host-route-${props.index}`}
    >
      <View class="flex-row flex-wrap items-center justify-end gap-1">
        <If when={active()}>
          <StatusBadge label="Connected" variant="success" />
        </If>
        <If when={status().status}>
          <UiText size="base" color={status().danger ? "destructive-text" : "foreground-muted"} testID={`host-route-${props.index}-status`}>
            {status().status ?? ""}
          </UiText>
        </If>
        <If when={props.index > 0}>
          <Menu compactMode="sheet"
            align="end"
            trigger={
              <View accessibilityLabel={`${address()}: Actions`} testID={`host-route-${props.index}-actions`}>
                <DropdownTrigger label="Actions" disabled={props.busy} />
              </View>
            }
          >
            <If when={canMoveUp()}>
              <MenuItem label="Move up" testID={`host-route-${props.index}-move-up`} onSelect={() => props.onMoveUp(props.route)} />
            </If>
            <MenuItem label="Remove" testID={`host-route-${props.index}-remove`} onSelect={() => props.onRemove(props.route)} />
          </Menu>
        </If>
      </View>
    </SettingsRow>
  );
}

export function HostRoutesSection(props: { host: HostStore }) {
  const core = CoreContext();
  const busyRouteId = signal<string | null>(null);
  const routeError = signal<{ routeId: string; message: string } | null>(null);
  const adding = signal(false);
  const blocker = () => addBackupBlocker(props.host);

  const runRouteChange = (routeId: string, change: () => Promise<unknown>, failure: string) => {
    batch(() => {
      routeError.set(null);
      busyRouteId.set(routeId);
    });
    void change()
      // Shown beside the route; nothing is logged, so no address leaves the device.
      .catch((error: unknown) => routeError.set({ routeId, message: `${failure}: ${error instanceof Error ? error.message : String(error)}` }))
      .finally(() => busyRouteId.set(null));
  };
  const moveUp = (route: HostRoute) => {
    if (core) runRouteChange(route.id, () => core.registry.moveRouteUp(props.host.id, route.id), "Unable to move the address");
  };
  const remove = (route: HostRoute) => {
    void confirmDialog({
      title: "Remove backup",
      message: `Remove ${routeAddress(props.host, route)} from ${hostLabel(props.host)}? Its access token is removed too.`,
      confirmLabel: "Remove",
      destructive: true,
    }).then((confirmed) => {
      if (confirmed && core) runRouteChange(route.id, () => core.registry.removeBackupRoute(props.host.id, route.id), "Unable to remove the backup");
    });
  };

  return (
    <SettingsSection title="Addresses" info={<SettingsInfoTip title="Addresses" info={ROUTES_INFO} testID="host-routes-info" />} testID="host-routes">
      <SettingsCard testID="host-page-connections-card">
        <Each of={routesOf(props.host)} key={(route) => route.id}>
          {(route, index) => (
            <RouteRow
              host={props.host}
              route={route()}
              index={index()}
              busy={busyRouteId() !== null}
              error={routeError()?.routeId === route().id ? routeError()!.message : null}
              onMoveUp={moveUp}
              onRemove={remove}
            />
          )}
        </Each>
      </SettingsCard>
      <View class="mt-3 flex-row flex-wrap items-center gap-3">
        <Button variant="outline" size="sm" leftIcon="plus" disabled={blocker() !== null} hitSlop={verticalHitSlop(BUTTON_HEIGHT.sm)} testID="host-routes-add" onPress={() => adding.set(true)}>
          Add backup address
        </Button>
        <If when={blocker()}>
          <UiText size="sm" color="foreground-muted" class="shrink grow basis-[200px]" testID="host-routes-add-reason">
            {blocker() ?? ""}
          </UiText>
        </If>
      </View>
      <If when={adding()}>
        <AddBackupRouteSheet host={props.host} onClose={() => adding.set(false)} />
      </If>
    </SettingsSection>
  );
}

// ---- Add backup address (backup-route-form.ts) -------------------------------------------------

function AddBackupRouteSheet(props: { host: HostStore; onClose: () => void }) {
  // BackupRouteFormModel: a field's issue shows once it was edited or a submit was attempted. Only iOS and Android
  // send a Cloudflare Access token (the source's `isNative` branch); elsewhere the draft has only the address.
  const draft = signal<BackupRouteDraft>({ address: "", clientId: "", clientSecret: "" });
  const touched = signal<Partial<Record<keyof BackupRouteDraft, boolean>>>({});
  const attempted = signal(false);
  const pending = signal(false);
  const failure = signal<string | null>(null);
  const issue = (field: keyof BackupRouteDraft) =>
    attempted() || touched()[field] ? (backupRouteIssues(draft())[field] ?? null) : null;
  const edit = (field: keyof BackupRouteDraft) => (value: string) =>
    batch(() => {
      draft.set({ ...draft(), [field]: value });
      touched.set({ ...touched(), [field]: true });
      failure.set(null);
    });
  const submit = () => {
    if (pending()) return;
    attempted.set(true);
    if (Object.keys(backupRouteIssues(draft())).length > 0) return;
    batch(() => {
      pending.set(true);
      failure.set(null);
    });
    void addBackupRoute(props.host, draft())
      .then(() => {
        pending.set(false);
        props.onClose();
      })
      .catch((error: unknown) => {
        batch(() => {
          pending.set(false);
          failure.set(describeBackupRouteFailure(error));
        });
      });
  };
  return (
    <FormDialog
      open
      title="Add backup address"
      onClose={props.onClose}
      pending={pending()}
      error={failure()}
      errorTestID="host-routes-add-failure"
      submit={{ label: "Add", pendingLabel: "Checking...", onPress: submit, testID: "host-routes-add-submit" }}
      testID="host-routes-add-sheet"
    >
      <UiText size="base" color="foreground-muted">
        Use wss:// for a tunnel, or this host's address on your home network, such as 192.168.0.20:3737. Either way the connection is encrypted to this
        host's daemon, and Hoorse checks it reaches that daemon before it saves it.
      </UiText>
      <FormField label="Address" error={issue("address")} testID="host-routes-address">
        <TextField
          value={draft().address}
          placeholder="wss://hoorse.example.com"
          keyboardType="url"
          readonly={pending()}
          autoFocus
          accessibilityLabel="Backup address"
          testID="host-routes-address-input"
          onChange={edit("address")}
          onSubmit={submit}
        />
      </FormField>
      <If
        when={isNative}
        else={
          <UiText size="base" color="foreground-muted">
            This app can't send a Cloudflare Access token. Add a token-protected backup in the phone app.
          </UiText>
        }
      >
        <FormField label="Access client ID" hint="Optional: a Cloudflare Access service token" error={issue("clientId")} testID="host-routes-client-id">
          <TextField
            value={draft().clientId}
            readonly={pending()}
            accessibilityLabel="Access client ID"
            testID="host-routes-client-id-input"
            onChange={edit("clientId")}
            onSubmit={submit}
          />
        </FormField>
        <FormField label="Access client secret" error={issue("clientSecret")} testID="host-routes-client-secret">
          <TextField
            value={draft().clientSecret}
            masked
            readonly={pending()}
            accessibilityLabel="Access client secret"
            testID="host-routes-client-secret-input"
            onChange={edit("clientSecret")}
            onSubmit={submit}
          />
        </FormField>
      </If>
    </FormDialog>
  );
}
