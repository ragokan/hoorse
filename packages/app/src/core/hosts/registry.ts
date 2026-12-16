// Saved hosts: the auto-detected local daemon plus remote hosts (URL + optional password, and
// backup addresses: hosts/routes.ts), persisted with NSH Storage. Their passwords and route headers go
// to core's secure store (native/secure-token-store.ts `HOST_PASSWORDS_ITEM`, `ROUTE_HEADERS_ITEM`):
// the Keychain or the Android Keystore where the app hands over the module, else their own Storage
// keys. Also keeps one persisted
// clientId per host (the daemon resumes a session for the same clientId within 90 s), and each
// host's appearance (color, badge, and the local host's name) on this device
// (docs/connected-hosts.md, hosts/appearance.ts).
import { Storage, signal, type Accessor } from "nsh";
import { createClientId } from "../ids";
import {
  defaultHostAppearance,
  parseHostAppearance,
  type HostAppearance,
  type HostBadgeDisplay,
  type HostColor,
} from "./appearance";
import {
  HOST_PASSWORDS_ITEM,
  ROUTE_HEADERS_ITEM,
  secureTokenStore,
  storageTokenStore,
  type SecureItem,
  type SecureStoreModule,
  type TokenStore,
} from "../native/secure-token-store";
import { localDaemonServerId } from "./discovery";
import { probeHost, type HostProber } from "./probe";
import {
  entryRoutes,
  hostReachChanged,
  normalizeStoredRoute,
  isRoutePath,
  normalizeStoredRouteHeaders,
  routeOfUrl,
  routeUrl,
  withBackupRoute,
  withEntryRoutes,
  withoutBackupRoute,
  withRouteMovedUp,
  type DirectTcpRoute,
  type HostRoute,
  type HostRoutes,
  type RoutedHost,
  type RouteHeaders,
} from "./routes";

export const LOCAL_HOST_ID = "local";

/**
 * A host the build carries and the person never types (Trustme's one server): its identity and routes come from the
 * build, so a relaunch re-reads them, and it is saved, with its password from the sign-in, once the person has one.
 */
export interface BuiltInHost {
  id: string;
  label: string;
  serverId: string;
  /** The primary, then its backups. */
  routes: HostRoutes;
}
const HOSTS_KEY = "core.hosts.v1";
const CLIENT_IDS_KEY = "core.clientIds.v1";
/** `{ [hostId]: { color, badgeDisplay, label? } }`; `label` is the local host's name here. */
const APPEARANCE_KEY = "core.hostAppearance.v1";

interface StoredAppearance extends HostAppearance {
  label?: string;
}

export interface HostEntry {
  id: string;
  kind: "local" | "remote";
  label: string;
  /** ws(s)://host:port/ws; for the local host, the last discovered endpoint. */
  url: string;
  /** Kept in core's secure store (`HOST_PASSWORDS_ITEM`), not on the host's row in Storage. */
  password?: string;
  /** Color and badge on this device (absent until loaded: read it as the defaults). */
  appearance?: HostAppearance;
  /**
   * The daemon's serverId: a host's identity (docs/connected-hosts.md). A remote's is saved when it
   * is probed or first connects; the local host's comes from discovery. Absent until known.
   */
  serverId?: string;
  /**
   * The local daemon's hostname from its pid file, until its daemon reports one (server_info): the name the
   * local host reads before its first connect. In memory only; connecting saves the name the daemon reports.
    */
  hostname?: string;
  /**
   * When this host was first saved (ISO): the oldest host is the default of the sidebar surfaces
   * (`entriesByAge`, `hostsByAge`). The local host is there from the first launch, so it reads as
   * the epoch (`LOCAL_HOST_CREATED_AT`). A merged host keeps the earliest; a host saved before
   * this field reads as the time it was loaded.
   */
  createdAt?: string;
  /**
   * The pinned daemon key of an encrypted primary: a backup moved to the front (routes.ts
   * `withRouteMovedUp`). `url` then dials `/ws/e2ee` and authenticates the daemon before hello.
   */
  e2eePublicKey?: string;
  /** Where an encrypted primary's socket is when it is not `E2EE_WS_PATH` (routes.ts `DirectTcpRoute.path`). */
  e2eePath?: string;
  /**
   * Backup addresses in dial order after `url` (Settings → Saved hosts → host → Addresses):
   * each end-to-end encrypted to the daemon key a trusted session pinned, or an address on the
   * tailnet or this device. Read them with `hostRoutes(entry)`; change them with the registry's
   * `removeBackupRoute` / `moveRouteUp`; add one with `HostConnection.addBackupRoute`, which
   * checks the address first (`saveBackupRoute` saves without checking).
   */
  backups?: DirectTcpRoute[];
  /**
   * Private request headers by route id, such as a Cloudflare Access token. Kept in core's secure
   * store (`ROUTE_HEADERS_ITEM`), as the password is, not on the host's row in Storage.
   */
  routeHeaders?: RouteHeaders;
}

/**
 * A remote host's routes: `url`, then its backups (routes.ts). The local host has one route, its
 * discovered endpoint, or none before discovery.
 */
export function hostRoutes(entry: Pick<HostEntry, "kind" | "url" | "e2eePublicKey" | "e2eePath" | "backups" | "routeHeaders">): RoutedHost | null {
  if (!entry.url) return null;
  try {
    if (entry.kind === "local") return { routes: [routeOfUrl(entry.url)] };
    return entryRoutes(entry);
  } catch {
    return null;
  }
}

/** `ActiveConnection`: what the host page's connection badge shows. */
export type ActiveConnection =
  | { type: "directTcp"; endpoint: string; display: string }
  | { type: "directSocket"; endpoint: string; display: "socket" };

/** The local host's creation time: it exists from the first launch, before any saved host. */
export const LOCAL_HOST_CREATED_AT = new Date(0).toISOString();

/** A host's creation time for ordering; a host without one sorts after those with one. */
export function hostCreatedAt(entry: Pick<HostEntry, "kind" | "createdAt">): string {
  return entry.createdAt ?? (entry.kind === "local" ? LOCAL_HOST_CREATED_AT : "\uffff");
}

/** Oldest first; ties keep their order. */
export function sortHostsByAge<T>(items: readonly T[], entry: (item: T) => Pick<HostEntry, "kind" | "createdAt">): T[] {
  return items
    .map((item, index) => ({ item, index, key: hostCreatedAt(entry(item)) }))
    .sort((a, b) => (a.key < b.key ? -1 : a.key > b.key ? 1 : a.index - b.index))
    .map(({ item }) => item);
}

/**
 * The connection a host is reached through: its `host:port` address.
 * A saved host reads the route carrying its session (`route`: `HostConnection.activeRoute()`), else
 * its saved address. The local daemon reads the address it is dialled at (its discovered `ws://<listen>/ws`,
 * `127.0.0.1:3737`), not the route's loopback name (`localhost:3737`); this app doesn't use a socket
 * transport.
 */
export function activeConnection(entry: Pick<HostEntry, "kind" | "url">, route?: HostRoute | null): ActiveConnection {
  const endpoint = entry.kind !== "local" && route ? route.endpoint : hostAddress(entry.url);
  return { type: "directTcp", endpoint, display: endpoint };
}

/**
 * A host's name for people: its label (saved, or renamed, on this device), else the hostname its daemon
 * reported, else its serverId, else its id.
 */
export function hostName(entry: Pick<HostEntry, "id" | "label" | "serverId">, hostname?: string | null): string {
  return entry.label.trim() || hostname?.trim() || entry.serverId || entry.id;
}

/** `ws://box.local:3737/ws` → `box.local:3737` (a path other than /ws stays). */
export function hostAddress(url: string): string {
  if (!url) return "";
  try {
    const parsed = new URL(url);
    const path = parsed.pathname === "/ws" || parsed.pathname === "/" ? "" : parsed.pathname;
    return `${parsed.host}${path}`;
  } catch {
    return url;
  }
}

/** An address that reports a saved host's serverId but wasn't typed for it. */
export class HostIdentityClaimRefusedError extends Error {
  constructor(label: string) {
    super(`This address reports the server id of ${label}.`);
    this.name = "HostIdentityClaimRefusedError";
  }
}

function newRemoteId() {
  return `host_${crypto.randomUUID().replace(/-/g, "").slice(0, 12)}`;
}

const LOCAL_ENTRY: HostEntry = { id: LOCAL_HOST_ID, kind: "local", label: "", url: "", createdAt: LOCAL_HOST_CREATED_AT };

/** Accepts `host:port`, `http(s)://…` or `ws(s)://…`; returns a `ws(s)://…/ws` URL. */
export function normalizeHostUrl(input: string): string {
  let url = input.trim();
  if (!url) throw new Error("Enter the host's address.");
  if (!/^[a-z][a-z0-9+.-]*:\/\//i.test(url)) url = `ws://${url}`;
  url = url.replace(/^http:/i, "ws:").replace(/^https:/i, "wss:");
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    throw new Error(`"${input}" is not a valid address.`);
  }
  if (parsed.protocol !== "ws:" && parsed.protocol !== "wss:") throw new Error("Use a ws:// or wss:// address.");
  const path = parsed.pathname === "/" || parsed.pathname === "" ? "/ws" : parsed.pathname;
  return `${parsed.protocol}//${parsed.host}${path}${parsed.search}`;
}

export class HostRegistry {
  private readonly remotes = signal<HostEntry[]>([]);
  private readonly listeners = new Set<() => void>();
  private clientIds: Record<string, string> = {};
  private appearances: Record<string, StoredAppearance> = {};
  private readonly local = signal<HostEntry>(LOCAL_ENTRY);
  private readonly localRemovedSignal = signal(false);
  /**
   * Saved rows this build can't read, kept hidden and written back unchanged (`readHostRegistry`
   * `unreadable`): a malformed row, or a second row for a loaded serverId. A host
   * saved again under a hidden row's serverId retires it, keeping its name, appearance and age
   * (`hiddenHostMetadata`).
   */
  private hiddenRows: Record<string, unknown>[] = [];
  private readonly connectionListeners = new Set<(id: string, before: HostEntry) => void>();
  /** The hosts' passwords and route headers, each in its own secure item (none when nothing persists). */
  private readonly secrets: readonly HostSecret[];
  /** The save in progress: saves run one at a time, so a secure item's map can't go back. */
  private saving: Promise<void> = Promise.resolve();
  /** Resolves once saved hosts are loaded. */
  readonly ready: Promise<void>;

  constructor(
    options: {
      includeLocal?: boolean;
      persist?: boolean;
      /** The `hoorse-secure-store` nshm (`createCore({ secureStore })`): secrets go to the Keychain or the Keystore. */
      secureStore?: SecureStoreModule | null;
      /** The build's own host (`signInBuiltIn`). */
      builtIn?: BuiltInHost;
    } = {},
  ) {
    this.builtIn = options.builtIn ?? null;
    this.includeLocal = options.includeLocal ?? true;
    this.persist = options.persist ?? true;
    const store = (item: SecureItem): TokenStore =>
      options.secureStore ? secureTokenStore(options.secureStore, item) : storageTokenStore(item.storageKey);
    this.secrets = this.persist
      ? [new HostSecret(store(HOST_PASSWORDS_ITEM), PASSWORD), new HostSecret(store(ROUTE_HEADERS_ITEM), ROUTE_HEADERS)]
      : [];
    this.ready = this.persist ? this.load() : Promise.resolve();
    if (!this.persist) this.applyAppearances();
  }
  private readonly includeLocal: boolean;
  private readonly persist: boolean;
  private readonly builtIn: BuiltInHost | null;

  /** Every host: local first, then saved remotes (tracked). */
  readonly entries: Accessor<HostEntry[]> = () =>
    this.includeLocal && !this.localRemovedSignal() ? [this.local(), ...this.remotes()] : this.remotes();

  /** Every host, oldest first (tracked): the first is the default. */
  readonly entriesByAge: Accessor<HostEntry[]> = () => sortHostsByAge(this.entries(), (entry) => entry);

  entry(id: string): HostEntry | undefined {
    return this.entries().find((entry) => entry.id === id);
  }

  /** The id of the build's own host, or null in a build that has none. */
  get builtInId(): string | null {
    return this.builtIn?.id ?? null;
  }

  /**
   * Saves the build's host with `password` (a device credential the daemon issued) and connects it. The host's
   * addresses are the build's, whatever a saved row said; a host saved already keeps its name and age. `routeHeaders`
   * (such as an Access token for its TLS addresses) replace the saved ones.
   */
  async signInBuiltIn(password: string, routeHeaders?: RouteHeaders): Promise<HostEntry> {
    await this.ready;
    const spec = this.builtIn;
    if (!spec) throw new Error("This build has no server.");
    const previous = this.remotes().find((entry) => entry.id === spec.id);
    const base = this.fromBuiltIn(spec, previous);
    const routed = routeHeaders ? withEntryRoutes(base, { routes: spec.routes, routeHeaders }) : base;
    const entry: HostEntry = { ...routed, password };
    this.remotes.set(previous ? this.remotes().map((row) => (row === previous ? entry : row)) : [...this.remotes(), entry]);
    await this.save();
    if (previous) this.connectionChanged(previous);
    this.emit();
    return entry;
  }

  /** Forgets the credential: the build's host leaves this device until the person signs in again. */
  async signOutBuiltIn(): Promise<void> {
    if (this.builtIn) await this.removeRemote(this.builtIn.id);
  }

  private fromBuiltIn(spec: BuiltInHost, previous?: HostEntry): HostEntry {
    const base: HostEntry = {
      ...(previous ?? { appearance: defaultHostAppearance(), createdAt: new Date().toISOString() }),
      id: spec.id,
      kind: "remote",
      label: previous?.label || spec.label,
      url: routeUrl(spec.routes[0]),
      serverId: spec.serverId,
    };
    return withEntryRoutes(base, { routes: spec.routes, ...(previous?.routeHeaders ? { routeHeaders: previous.routeHeaders } : {}) });
  }

  /** A saved built-in host dials the build's addresses, so an update that moves the server reaches it. */
  private async refreshBuiltIn() {
    const spec = this.builtIn;
    const previous = spec && this.remotes().find((entry) => entry.id === spec.id);
    if (!spec || !previous) return;
    const next = this.fromBuiltIn(spec, previous);
    if (JSON.stringify(next) === JSON.stringify(previous)) return;
    this.remotes.set(this.remotes().map((row) => (row === previous ? next : row)));
    await this.save().catch((error: unknown) => console.warn("[core] could not save hosts", error));
  }

  /** Called when the host list changes (not tracked; for stores without an owner). */
  onChange(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  /** A host's appearance on this device (tracked; the defaults when none is saved). */
  appearance(id: string): HostAppearance {
    return this.entry(id)?.appearance ?? defaultHostAppearance();
  }

  /** Sets a host's color (Settings → host → Appearance). */
  setHostColor(id: string, color: HostColor): Promise<void> {
    return this.setAppearance(id, { color });
  }

  /** Sets how a host's badge shows on rows; null goes back to the default (local hides, remote shows). */
  setHostBadgeDisplay(id: string, badgeDisplay: HostBadgeDisplay | null): Promise<void> {
    return this.setAppearance(id, { badgeDisplay });
  }

  async setAppearance(id: string, patch: Partial<HostAppearance>): Promise<void> {
    await this.ready;
    if (!this.entry(id)) throw new Error("Unknown host.");
    const current = this.appearances[id] ?? defaultHostAppearance();
    const next: StoredAppearance = parseHostAppearance({ ...current, ...patch })!;
    if (current.label) next.label = current.label;
    this.appearances = { ...this.appearances, [id]: next };
    this.applyAppearances();
    await this.saveAppearances();
    this.emit();
  }

  /**
   * Renames a host on this device. A remote's label is saved with it; the local host's is kept
   * with its appearance (blank goes back to the name its daemon reports).
   */
  async renameHost(id: string, label: string): Promise<void> {
    await this.ready;
    if (id !== LOCAL_HOST_ID) return this.updateRemote(id, { label });
    const current = this.appearances[id] ?? defaultHostAppearance();
    const next: StoredAppearance = { color: current.color, badgeDisplay: current.badgeDisplay };
    if (label.trim()) next.label = label.trim();
    this.appearances = { ...this.appearances, [id]: next };
    this.applyAppearances();
    await this.saveAppearances();
    this.emit();
  }

  /** Records the local endpoint discovery found (display only), with the serverId and hostname its pid file names. */
  setLocalUrl(url: string, serverId?: string, hostname?: string) {
    const local = this.local();
    if (local.url !== url || (serverId && local.serverId !== serverId) || (hostname && local.hostname !== hostname))
      this.local.set({ ...local, url, ...(serverId ? { serverId } : {}), ...(hostname ? { hostname } : {}) });
  }

  /** True after the local host was removed (Settings → host → Remove host); Add host brings it back. */
  readonly localRemoved: Accessor<boolean> = () => this.localRemovedSignal();

  /**
   * Called when a host's connection settings change: its address, password or serverId (a moved
   * host). Core rebuilds that host's client.
   */
  onConnectionChange(listener: (id: string, before: HostEntry) => void): () => void {
    this.connectionListeners.add(listener);
    return () => this.connectionListeners.delete(listener);
  }

  /**
   * Removes a host from this device (the "Remove host" action; any host, the local one
   * too). Its label, appearance and clientId go with it. The local host stays removed until Add
   * host reaches this machine's daemon again (`upsertHost`) or `restoreLocal()`.
   */
  async removeHost(id: string): Promise<void> {
    await this.ready;
    if (id !== LOCAL_HOST_ID) return this.removeRemote(id);
    const appearance = this.appearances[id];
    const clientId = this.clientIds[id];
    const alreadyRemoved = this.localRemovedSignal();
    delete this.clientIds[id];
    if (this.appearances[id]) {
      const { [id]: _removed, ...rest } = this.appearances;
      this.appearances = rest;
      this.applyAppearances();
    }
    // Flipped before the write (the saved value is this signal); restored when it fails.
    this.localRemovedSignal.set(true);
    try {
      if (appearance) await this.saveAppearances();
      await this.save();
    } catch (error) {
      // The removal did not persist: the local host stays listed until it does.
      this.localRemovedSignal.set(alreadyRemoved);
      await this.restoreRemovalMetadata(id, clientId, appearance);
      throw error;
    }
    this.emit();
  }

  /** Shows the local host again after `removeHost("local")`. */
  async restoreLocal(): Promise<void> {
    await this.ready;
    if (!this.localRemovedSignal()) return;
    this.localRemovedSignal.set(false);
    await this.save();
    this.emit();
  }

  /**
   * Remembers the serverId a host's daemon reported. A remote keeps the first one: later
   * connections are bound to it (a different daemon at the address reads as a mismatch).
   */
  recordServerId(id: string, serverId: string) {
    if (!serverId) return;
    if (id === LOCAL_HOST_ID) {
      if (this.local().serverId !== serverId) this.local.set({ ...this.local(), serverId });
      return;
    }
    const list = this.remotes();
    const at = list.findIndex((entry) => entry.id === id);
    if (at < 0 || list[at]!.serverId) return;
    const copy = list.slice();
    copy[at] = { ...list[at]!, serverId };
    this.remotes.set(copy);
    void this.save().catch(() => {});
  }

  /**
   * Remembers the hostname a daemon reported (server_info). The local host has no name of its own until
   * then: its daemon's hostname becomes its name, saved on this device, as a saved host's is at save time.
   * A name already saved, or renamed, is kept.
   */
  async recordHostname(id: string, hostname: string | null | undefined): Promise<void> {
    const name = hostname?.trim();
    if (!name || id !== LOCAL_HOST_ID) return;
    await this.ready;
    if (this.appearances[id]?.label) return;
    const current = this.appearances[id] ?? defaultHostAppearance();
    this.appearances = { ...this.appearances, [id]: { color: current.color, badgeDisplay: current.badgeDisplay, label: name } };
    this.applyAppearances();
    await this.saveAppearances();
    this.emit();
  }

  /**
   * Saves a probed address on the host its daemon names (docs/connected-hosts.md "One connection per host"):
   *
   * - **This machine's daemon** (`serverId` is the local daemon's): the local host, restored if it
   *   was removed. It keeps connecting through discovery; saved remotes with that serverId merge into it.
   * - **A saved host with that serverId, or saved at that address:** it moves to the address, keeping
   *   its id, label and appearance. A password follows only to the same address, unless one is given.
   * - **Otherwise** a new remote named `label`, else the daemon's hostname, else its serverId.
   *
   * Without `moveSavedHost` (an address the user didn't type), a saved host with that serverId at
   * another address is refused with `HostIdentityClaimRefusedError` and nothing is saved.
   */
  async upsertHost(
    input: {
      serverId: string;
      url: string;
      password?: string;
      label?: string;
      hostname?: string | null;
      /** A key pairing proved: `url` is saved as an encrypted primary to it. */
      e2eePublicKey?: string;
    },
    options: { moveSavedHost?: boolean; localServerId?: string | null } = {},
  ): Promise<{ entry: HostEntry; isNewHost: boolean }> {
    await this.ready;
    const serverId = input.serverId.trim();
    if (!serverId) throw new Error("serverId is required");
    const url = normalizeHostUrl(input.url);
    const label = input.label?.trim() || input.hostname?.trim() || serverId;
    const key = input.e2eePublicKey || undefined;
    const isLocalServer =
      options.localServerId !== undefined
        ? !!options.localServerId && serverId === options.localServerId
        : serverId === localDaemonServerId();
    const remotes = this.remotes();
    if (this.includeLocal && isLocalServer) {
      const merged = remotes.filter((entry) => entry.serverId === serverId);
      const wasRemoved = this.localRemovedSignal();
      if (!merged.length && !wasRemoved) return { entry: this.local(), isNewHost: false };
      if (merged.length) await this.forgetRemotes(merged.map((entry) => entry.id));
      this.localRemovedSignal.set(false);
      await this.save();
      this.emit();
      return { entry: this.local(), isNewHost: wasRemoved };
    }
    if (!options.moveSavedHost) {
      const claimed = remotes.find((entry) => entry.serverId === serverId);
      if (claimed && claimed.url !== url) throw new HostIdentityClaimRefusedError(claimed.label);
    }
    const matches = remotes.filter((entry) => entry.serverId === serverId || entry.url === url);
    if (!matches.length) {
      // A hidden row for this serverId (a saved host this build can't read): the new host keeps its name,
      // appearance and age, and the row retires.
      const hidden = this.retireHidden(serverId);
      const hiddenLabel = typeof hidden?.label === "string" ? hidden.label.trim() : "";
      const id = newRemoteId();
      const hiddenAppearance = typeof hidden?.id === "string" ? this.appearances[hidden.id] : undefined;
      if (hiddenAppearance && typeof hidden?.id === "string") {
        const { [hidden.id]: _moved, ...rest } = this.appearances;
        this.appearances = { ...rest, [id]: { color: hiddenAppearance.color, badgeDisplay: hiddenAppearance.badgeDisplay } };
        await this.saveAppearances();
      }
      const entry: HostEntry = {
        id,
        kind: "remote",
        label: hiddenLabel && hiddenLabel !== serverId ? hiddenLabel : label,
        url,
        serverId,
        ...(input.password ? { password: input.password } : {}),
        ...(key ? { e2eePublicKey: key } : {}),
        appearance: hiddenAppearance
          ? { color: hiddenAppearance.color, badgeDisplay: hiddenAppearance.badgeDisplay }
          : defaultHostAppearance(),
        createdAt: typeof hidden?.createdAt === "string" ? hidden.createdAt : new Date().toISOString(),
      };
      this.remotes.set([...remotes, entry]);
      await this.save();
      this.emit();
      return { entry, isNewHost: true };
    }
    // A hidden row for a serverId a saved host now holds retires with the next save.
    this.retireHidden(serverId);
    const previous = matches.find((entry) => entry.serverId === serverId) ?? matches[0]!;
    // An encrypted primary at the address is another connection (its id is prefixed `e2ee:`).
    const sameConnection = previous.url === url && previous.e2eePublicKey === key;
    // Backups are pinned to the daemon that answered when they were added: only the same server
    // id keeps them, minus one at the new primary's address (upsertHostInProfiles).
    const primary = routeOfUrl(url, key);
    const backups =
      previous.serverId === serverId ? (previous.backups ?? []).filter((route) => route.id !== primary.id) : [];
    // A password never follows a host to another address.
    const password = input.password ?? (sameConnection ? previous.password : undefined);
    const nextLabel = previous.label === previous.serverId ? label : previous.label;
    // A merged host keeps the earliest creation time (upsertHostInProfiles).
    const createdAt = matches.reduce<string | undefined>(
      (earliest, entry) => (entry.createdAt && (!earliest || entry.createdAt < earliest) ? entry.createdAt : earliest),
      previous.createdAt,
    );
    if (
      matches.length === 1 &&
      previous.serverId === serverId &&
      sameConnection &&
      backups.length === (previous.backups?.length ?? 0) &&
      previous.password === password &&
      previous.label === nextLabel
    )
      return { entry: previous, isNewHost: false };
    const { password: _previousPassword, ...rest } = withEntryRoutes(previous, {
      routes: [primary, ...backups],
      ...(previous.routeHeaders ? { routeHeaders: previous.routeHeaders } : {}),
    });
    const next: HostEntry = { ...rest, ...(password ? { password } : {}), serverId, url, label: nextLabel, ...(createdAt ? { createdAt } : {}) };
    const firstIndex = remotes.indexOf(matches[0]!);
    const kept = remotes.filter((entry) => !matches.includes(entry));
    kept.splice(firstIndex, 0, next);
    const retired = matches.filter((entry) => entry !== previous).map((entry) => entry.id);
    this.remotes.set(kept);
    if (retired.length) await this.forgetRemotes(retired, false);
    await this.save();
    this.connectionChanged(previous);
    this.emit();
    return { entry: next, isNewHost: false };
  }

  /**
   * Add host (host-runtime `probeAndUpsertDirectConnection`): probes the address, then
   * `upsertHost` with what answered. The user typed it, so it may move a saved host
   * (`moveSavedHost` defaults to true). Probe failures are `HostProbeError`s.
   */
  async probeAndUpsert(
    input: {
      url: string;
      password?: string;
      label?: string;
      timeoutMs?: number;
      signal?: AbortSignal;
      /**
       * A key pairing proved (host-runtime `probeAndUpsertDirectConnection`): the address is
       * probed and saved as an encrypted route to it.
       */
      e2eePublicKey?: string;
    },
    options: { probe?: HostProber; moveSavedHost?: boolean; localServerId?: string | null } = {},
  ): Promise<{ entry: HostEntry; serverId: string; hostname: string | null; isNewHost: boolean }> {
    const url = normalizeHostUrl(input.url);
    const password = input.password?.trim() || undefined;
    const key = input.e2eePublicKey || undefined;
    const encrypted = key ? routeOfUrl(url, key) : null;
    if (key && !encrypted?.e2eePublicKey) throw new Error("Invalid daemon key");
    const probed = await (options.probe ?? probeHost)({
      url,
      retryAfterDenial: true,
      ...(password ? { password } : {}),
      ...(encrypted ? { routes: { routes: [encrypted] } } : {}),
      ...(input.timeoutMs !== undefined ? { timeoutMs: input.timeoutMs } : {}),
      ...(input.signal ? { signal: input.signal } : {}),
    });
    const { entry, isNewHost } = await this.upsertHost(
      {
        serverId: probed.serverId,
        url,
        ...(password ? { password } : {}),
        ...(key ? { e2eePublicKey: key } : {}),
        ...(input.label ? { label: input.label } : {}),
        hostname: probed.hostname,
      },
      { moveSavedHost: options.moveSavedHost ?? true, ...(options.localServerId !== undefined ? { localServerId: options.localServerId } : {}) },
    );
    return { entry, serverId: probed.serverId, hostname: probed.hostname, isNewHost };
  }

  /** Removes and returns the hidden row saved under `serverId`, if any (not saved). */
  private retireHidden(serverId: string): Record<string, unknown> | undefined {
    const at = this.hiddenRows.findIndex((row) => typeof row.serverId === "string" && row.serverId.trim() === serverId);
    if (at < 0) return undefined;
    const [row] = this.hiddenRows.splice(at, 1);
    return row;
  }

  /** Drops remotes merged into another host, with their appearances and clientIds (not saved). */
  private async forgetRemotes(ids: readonly string[], dropEntries = true) {
    if (dropEntries) this.remotes.set(this.remotes().filter((entry) => !ids.includes(entry.id)));
    let appearances = false;
    for (const id of ids) {
      delete this.clientIds[id];
      if (this.appearances[id]) {
        const { [id]: _removed, ...rest } = this.appearances;
        this.appearances = rest;
        appearances = true;
      }
    }
    if (appearances) await this.saveAppearances();
  }

  private connectionChanged(before: HostEntry) {
    for (const listener of [...this.connectionListeners]) listener(before.id, before);
  }

  async addRemote(input: { label?: string; url: string; password?: string }): Promise<HostEntry> {
    await this.ready;
    const url = normalizeHostUrl(input.url);
    if (this.remotes().some((entry) => entry.url === url)) throw new Error("That host is already saved.");
    const entry: HostEntry = {
      id: `host_${crypto.randomUUID().replace(/-/g, "").slice(0, 12)}`,
      kind: "remote",
      label: input.label?.trim() || new URL(url).host,
      url,
      ...(input.password ? { password: input.password } : {}),
      appearance: defaultHostAppearance(),
      createdAt: new Date().toISOString(),
    };
    this.remotes.set([...this.remotes(), entry]);
    await this.save();
    this.emit();
    return entry;
  }

  async updateRemote(id: string, patch: Partial<Pick<HostEntry, "label" | "url" | "password">>): Promise<void> {
    await this.ready;
    const list = this.remotes();
    const at = list.findIndex((entry) => entry.id === id);
    if (at < 0) throw new Error("Unknown host.");
    const current = list[at]!;
    const next: HostEntry = {
      ...current,
      ...(patch.label !== undefined ? { label: patch.label.trim() || current.label } : {}),
      ...(patch.url !== undefined ? { url: normalizeHostUrl(patch.url) } : {}),
    };
    // A typed primary is a plain address: the pin of an encrypted primary doesn't follow it.
    if (next.url !== current.url) {
      delete next.e2eePublicKey;
      delete next.e2eePath;
    }
    if (patch.password !== undefined) {
      if (patch.password) next.password = patch.password;
      else delete next.password;
    }
    const copy = list.slice();
    copy[at] = next;
    this.remotes.set(copy);
    await this.save();
    if (next.url !== current.url || next.password !== current.password) this.connectionChanged(current);
    this.emit();
  }

  /**
   * Saves `route` as a backup of a remote host: a backup at
   * that address is replaced where it stands, a new one goes after the backups of its kind, and an
   * encrypted primary at that address is re-pinned (how a changed key on the first address is
   * fixed). Throws the model's reason for a route that can't be a backup. It doesn't check the
   * address: `HostConnection.addBackupRoute` connects through it first, then calls this.
   */
  saveBackupRoute(id: string, route: DirectTcpRoute, headers?: Readonly<Record<string, string>>): Promise<HostEntry> {
    return this.updateRoutes(id, (host) => withBackupRoute(host, route, headers));
  }

  /** Removes a backup and its private headers; the host reconnects through what is left. */
  removeBackupRoute(id: string, routeId: string): Promise<HostEntry> {
    return this.updateRoutes(id, (host) => withoutBackupRoute(host, routeId));
  }

  /** Moves a route one place earlier; the first route is the primary (`moveRouteUpIssue` says why not). */
  moveRouteUp(id: string, routeId: string): Promise<HostEntry> {
    return this.updateRoutes(id, (host) => withRouteMovedUp(host, routeId));
  }

  /** Replaces a remote's routes through the model; a change to how it is reached rebuilds its client. */
  async updateRoutes(id: string, change: (host: RoutedHost) => RoutedHost): Promise<HostEntry> {
    await this.ready;
    const list = this.remotes();
    const at = list.findIndex((entry) => entry.id === id);
    if (at < 0) throw new Error(id === LOCAL_HOST_ID ? "The local host has no backup addresses." : "Unknown host.");
    const current = list[at]!;
    const before = entryRoutes(current);
    const after = change(before);
    if (!hostReachChanged(before, after)) return current;
    const next = withEntryRoutes(current, after);
    const copy = list.slice();
    copy[at] = next;
    this.remotes.set(copy);
    await this.save();
    this.connectionChanged(current);
    this.emit();
    return next;
  }

  async removeRemote(id: string): Promise<void> {
    await this.ready;
    const before = this.remotes();
    const index = before.findIndex((entry) => entry.id === id);
    const removed = before[index];
    if (!removed) return;
    const appearance = this.appearances[id];
    const clientId = this.clientIds[id];
    this.remotes.set(before.filter((entry) => entry.id !== id));
    // A hidden row under the removed host's serverId goes too, so it can't come back.
    const hidden = removed.serverId ? this.retireHidden(removed.serverId) : undefined;
    delete this.clientIds[id];
    if (this.appearances[id]) {
      const { [id]: _removed, ...rest } = this.appearances;
      this.appearances = rest;
    }
    try {
      if (appearance) await this.saveAppearances();
      await this.save();
    } catch (error) {
      // The removal did not persist: the host stays listed (and no later save silently persists
      // the failed removal either).
      const current = this.remotes().slice();
      if (!current.some((entry) => entry.id === id || entry.url === removed.url || (removed.serverId && entry.serverId === removed.serverId))) {
        current.splice(index, 0, removed);
        this.remotes.set(current);
        if (hidden) this.hiddenRows.push(hidden);
        await this.restoreRemovalMetadata(id, clientId, appearance);
      }
      throw error;
    }
    this.emit();
  }

  private async restoreRemovalMetadata(id: string, clientId: string | undefined, appearance: StoredAppearance | undefined) {
    if (clientId) this.clientIds[id] ??= clientId;
    if (appearance && !this.appearances[id]) this.appearances = { ...this.appearances, [id]: appearance };
    this.applyAppearances();
    // A failed save may already have written one part of the registry. Repair it if storage
    // is writable again, while reporting the original removal error to the caller.
    await Promise.allSettled([this.save(), ...(appearance ? [this.saveAppearances()] : [])]);
  }

  /** The persisted clientId of a host (`cid_…`), made on first use. */
  async clientId(hostId: string): Promise<string> {
    await this.ready;
    let id = this.clientIds[hostId];
    if (!id) {
      id = createClientId();
      this.clientIds[hostId] = id;
      await this.save();
    }
    return id;
  }

  private emit() {
    for (const listener of [...this.listeners]) listener();
  }

  private async load() {
    let dropped = false;
    try {
      const [hosts, ids] = await Promise.all([Storage.getItem(HOSTS_KEY), Storage.getItem(CLIENT_IDS_KEY)]);
      const parsed = hosts ? (JSON.parse(hosts) as { remotes?: unknown; localRemoved?: unknown }) : {};
      this.localRemovedSignal.set(parsed.localRemoved === true);
      const own = ownServerFirst(Array.isArray(parsed.remotes) ? (parsed.remotes as unknown[]) : [], this.builtIn);
      const rows = own.rows;
      dropped = own.dropped;
      // A host saved before creation times reads as now.
      const now = new Date().toISOString();
      const remotes: HostEntry[] = [];
      const hidden: Record<string, unknown>[] = [];
      for (const row of rows) {
        const entry = readableRemote(row);
        if (!entry || (entry.serverId && remotes.some((loaded) => loaded.serverId === entry.serverId))) {
          if (row && typeof row === "object" && !Array.isArray(row)) hidden.push(row as Record<string, unknown>);
          continue;
        }
        remotes.push(readStoredRemote(entry, now));
      }
      this.remotes.set(remotes);
      this.hiddenRows = hidden;
      this.clientIds = ids ? (JSON.parse(ids) as Record<string, string>) : {};
    } catch (error) {
      console.error("[core] could not read saved hosts", error);
    }
    await this.loadSecrets();
    await this.refreshBuiltIn();
    // A dropped row's password leaves the secure store with this save.
    if (dropped) await this.save().catch((error: unknown) => console.warn("[core] could not save hosts", error));
    try {
      this.appearances = await this.loadAppearances();
    } catch (error) {
      console.error("[core] could not read host appearances", error);
    }
    this.applyAppearances();
    this.emit();
  }

  /**
   * Puts each saved secret on its host. A secret a host row still holds (saved before the secure
   * store, or while it couldn't be read) moves into the store and leaves the row once the store
   * holds it. A store that can't be read leaves the rows as they are, and `save` keeps that secret
   * on them until a later launch reads it.
   */
  private async loadSecrets() {
    let moved = false;
    for (const secret of this.secrets) {
      const read = await secret.load(this.remotes());
      if (!read) continue;
      moved ||= read.moved;
      this.remotes.set(this.remotes().map((entry) => secret.field.apply(entry, read.values[entry.id])));
    }
    if (moved) await this.save().catch((error: unknown) => console.warn("[core] could not save hosts", error));
  }

  private async loadAppearances(): Promise<Record<string, StoredAppearance>> {
    const raw = await Storage.getItem(APPEARANCE_KEY);
    return raw === null || raw === undefined ? {} : parseAppearances(raw);
  }

  /** Puts each saved appearance (and the local host's name) on its entry. */
  private applyAppearances() {
    const local = this.local();
    const stored = this.appearances[LOCAL_HOST_ID];
    const localNext: HostEntry = {
      ...local,
      label: stored?.label ?? "",
      appearance: stored ? { color: stored.color, badgeDisplay: stored.badgeDisplay } : defaultHostAppearance(),
    };
    if (!sameEntry(local, localNext)) this.local.set(localNext);
    const remotes = this.remotes();
    let changed = false;
    const next = remotes.map((entry) => {
      const saved = this.appearances[entry.id];
      const appearance = saved ? { color: saved.color, badgeDisplay: saved.badgeDisplay } : defaultHostAppearance();
      if (entry.appearance && sameAppearance(entry.appearance, appearance)) return entry;
      changed = true;
      return { ...entry, appearance };
    });
    if (changed) this.remotes.set(next);
  }

  private async saveAppearances() {
    if (!this.persist) return;
    await Storage.setItem(APPEARANCE_KEY, JSON.stringify(this.appearances));
  }

  private save(): Promise<void> {
    if (!this.persist) return Promise.resolve();
    const run = this.saving.then(() => this.write());
    this.saving = run.catch(() => {});
    return run;
  }

  private async write() {
    // Each secret the store holds leaves the rows in Storage; a failed write fails the save.
    const rows = this.remotes();
    const held: HostSecretField[] = [];
    for (const secret of this.secrets) if (await secret.save(rows)) held.push(secret.field);
    await Storage.setItem(
      HOSTS_KEY,
      JSON.stringify({
        remotes: [...rows.map((entry) => held.reduce((row, field) => field.strip(row), entry)), ...this.hiddenRows],
        ...(this.localRemovedSignal() ? { localRemoved: true } : {}),
      }),
    );
    await Storage.setItem(CLIENT_IDS_KEY, JSON.stringify(this.clientIds));
  }
}

/** A secret of a saved host: how the secure store keeps it (text by host id), and its place on the entry. */
interface HostSecretField {
  readonly name: string;
  /** The host's value as the store keeps it, or null when it has none. */
  encode(entry: HostEntry): string | null;
  /** `entry` with the stored `value` (none: as it is). */
  apply(entry: HostEntry, value: string | undefined): HostEntry;
  /** `entry` without it, as its row in Storage. */
  strip(entry: HostEntry): HostEntry;
}

const PASSWORD: HostSecretField = {
  name: "passwords",
  encode: (entry) => entry.password || null,
  apply: (entry, value) => (value && entry.password !== value ? { ...entry, password: value } : entry),
  strip: (entry) => {
    if (entry.password === undefined) return entry;
    const { password: _password, ...rest } = entry;
    return rest;
  },
};

const ROUTE_HEADERS: HostSecretField = {
  name: "route headers",
  encode: (entry) => (entry.routeHeaders && Object.keys(entry.routeHeaders).length ? JSON.stringify(entry.routeHeaders) : null),
  apply: (entry, value) => {
    if (value === undefined || value === ROUTE_HEADERS.encode(entry)) return entry;
    let parsed: unknown;
    try {
      parsed = JSON.parse(value);
    } catch {
      return entry;
    }
    const routeHeaders = normalizeStoredRouteHeaders(parsed);
    if (!routeHeaders) return entry;
    // As a row's headers are read (`readStoredRemote`): only for the host's routes that take them.
    try {
      return withEntryRoutes(entry, entryRoutes({ ...entry, routeHeaders }));
    } catch {
      return entry;
    }
  },
  strip: (entry) => {
    if (entry.routeHeaders === undefined) return entry;
    const { routeHeaders: _headers, ...rest } = entry;
    return rest;
  },
};

/**
 * One secret of the saved hosts in its own item of core's secure store (its Storage key without
 * the module): text by host id.
 */
class HostSecret {
  /** What the store holds, as last read or written; null until it has been read. */
  private saved: Record<string, string> | null = null;

  constructor(
    private readonly store: TokenStore,
    readonly field: HostSecretField,
  ) {}

  /**
   * Reads the store and moves in what `rows` still hold (a row's value is the newer). Null when the
   * store can't be read now, or the move can't be written: then nothing is written this launch.
   */
  async load(rows: readonly HostEntry[]): Promise<{ values: Record<string, string>; moved: boolean } | null> {
    let saved: Record<string, string>;
    try {
      saved = await this.store.read();
    } catch (error) {
      console.warn(`[core] could not read the saved host ${this.field.name}`, error);
      return null;
    }
    const values = { ...saved };
    let moved = false;
    for (const entry of rows) {
      const value = this.field.encode(entry);
      if (value === null || values[entry.id] === value) continue;
      values[entry.id] = value;
      moved = true;
    }
    if (moved) {
      try {
        await this.store.write(values);
      } catch (error) {
        console.warn(`[core] could not move the host ${this.field.name} out of Storage`, error);
        return null;
      }
    }
    this.saved = values;
    return { values, moved };
  }

  /** Writes the hosts' values when they changed; false while the store hasn't been read (the rows keep them). */
  async save(rows: readonly HostEntry[]): Promise<boolean> {
    if (!this.saved) return false;
    const next: Record<string, string> = {};
    for (const entry of rows) {
      const value = this.field.encode(entry);
      if (value !== null) next[entry.id] = value;
    }
    if (!sameValues(next, this.saved)) {
      await this.store.write(next);
      this.saved = next;
    }
    return true;
  }
}

function sameValues(a: Record<string, string>, b: Record<string, string>): boolean {
  const keys = Object.keys(a);
  return keys.length === Object.keys(b).length && keys.every((key) => b[key] === a[key]);
}

/** A stored row this build can read as a remote, else null (`hiddenRows`). */
/**
 * A build's own server is its built-in host alone. Another saved row for that server (a host added by hand before the build
 * carried one) is dropped, password and all, and the built-in row reads first wherever it was saved, so the one-row-per-server
 * rule in `load` never hides it behind an older row. Without a built-in host the rows are as saved.
 */
function ownServerFirst(rows: unknown[], builtIn: BuiltInHost | null): { rows: unknown[]; dropped: boolean } {
  if (!builtIn) return { rows, dropped: false };
  const own: unknown[] = [];
  const rest: unknown[] = [];
  let dropped = false;
  for (const row of rows) {
    const entry = readableRemote(row);
    if (entry?.id === builtIn.id) own.push(row);
    else if (entry?.serverId === builtIn.serverId) dropped = true;
    else rest.push(row);
  }
  return { rows: [...own, ...rest], dropped };
}

function readableRemote(row: unknown): HostEntry | null {
  if (!row || typeof row !== "object" || Array.isArray(row)) return null;
  const entry = row as Record<string, unknown>;
  if (typeof entry.id !== "string" || typeof entry.url !== "string" || typeof entry.label !== "string") return null;
  return entry as unknown as HostEntry;
}

/**
 * A saved remote read back. A host saved before creation times reads as now; a backup this build
 * can't read is skipped, and headers of routes it no longer has go.
 */
function readStoredRemote(entry: HostEntry, now: string): HostEntry {
  const { backups: rawBackups, routeHeaders: rawHeaders, e2eePublicKey: rawKey, e2eePath: rawPath, ...rest } = entry as HostEntry & Record<string, unknown>;
  const backups = Array.isArray(rawBackups)
    ? rawBackups.map(normalizeStoredRoute).filter((route): route is DirectTcpRoute => route !== null)
    : [];
  const routeHeaders = normalizeStoredRouteHeaders(rawHeaders);
  const key = typeof rawKey === "string" ? rawKey : undefined;
  const base: HostEntry = {
    ...rest,
    kind: "remote",
    createdAt: typeof entry.createdAt === "string" ? entry.createdAt : now,
    ...(key ? { e2eePublicKey: key } : {}),
    ...(key && isRoutePath(rawPath) ? { e2eePath: rawPath } : {}),
  };
  try {
    return withEntryRoutes(base, entryRoutes({ ...base, backups, ...(routeHeaders ? { routeHeaders } : {}) }));
  } catch {
    // An unreadable URL: the host stays listed and fails to connect, as before backups.
    return base;
  }
}

function parseAppearances(raw: string): Record<string, StoredAppearance> {
  try {
    const parsed = JSON.parse(raw) as unknown;
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return {};
    const out: Record<string, StoredAppearance> = {};
    for (const [id, value] of Object.entries(parsed as Record<string, unknown>)) {
      const appearance = parseHostAppearance(value);
      if (!appearance) continue;
      const label = (value as { label?: unknown }).label;
      out[id] = typeof label === "string" && label.trim() ? { ...appearance, label: label.trim() } : appearance;
    }
    return out;
  } catch {
    return {};
  }
}

function sameAppearance(a: HostAppearance, b: HostAppearance) {
  return a.color === b.color && a.badgeDisplay === b.badgeDisplay;
}

function sameEntry(a: HostEntry, b: HostEntry) {
  return a.label === b.label && !!a.appearance && !!b.appearance && sameAppearance(a.appearance, b.appearance);
}
