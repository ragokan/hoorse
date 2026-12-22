// One DaemonClient per host: connection status as a signal, serverId binding, reconnect (the
// client's own backoff) and a stable transport facade that survives replacing the client (the
// local daemon moving to another address). A remote with backup addresses dials its
// routes staggered, primary first, and returns to the primary when it can (hosts/routes.ts). Every
// client names the device in hello (hosts/client-info.ts) and reads compressed text frames
// (hosts/text-frames.ts). The app's lifecycle and the network move every client (hosts/app-state.ts): hidden, resumed,
// retried when the network comes back; once the app reports opening, or a phone app comes back, a
// remote host reads Connecting for a while (`connectingWindowMs`), and its retries widen after two
// minutes away (hosts/offline-backoff.ts).
import { appInfo, signal, type Accessor } from "nsh";
import {
  DaemonAuthenticationError,
  DaemonClient,
  DEFAULT_ROUTE_ID,
  type ConnectionState,
  type DaemonAuthFailureReason,
} from "../client/daemon-client";
import { createClientId } from "../ids";
import { APP_NAME } from "../native/app-channel";
import { MIN_DAEMON_VERSION } from "../version";
import {
  daemonTransport,
  httpOriginOf,
  type EventDemand,
  type EventFrame,
  type EventsHandle,
  type FileSubscription,
  type FileVersion,
  type HostTransport,
} from "../transport";
import type { ServerInfo } from "../types";
import { helloClientInfo } from "./client-info";
import { discoverLocalDaemon, localDaemonServerId, readLocalCredential, refreshLocalDaemonServerId } from "./discovery";
import { probeHost, type HostProber } from "./probe";
import { hostRoutes, type HostEntry, type HostRegistry } from "./registry";
import {
  BackupRouteError,
  BackupRouteMismatchError,
  backupRouteFor,
  confirmRouteKeys,
  describeBackupRouteFailure,
  isEncryptedRoute,
  needsRoutes,
  noteRouteAttempt,
  pinningRouteIssue,
  readE2eeRouteSupport,
  routedClientOptions,
  routeIndexOf,
  withBackupRoute,
  type HostRoute,
  type HostRoutes,
  type RouteKeyFaults,
} from "./routes";
import { textFrameReaders } from "./text-frames";
import { E2eeUnavailableError } from "./e2ee";
import { appRoutePlatform } from "./websocket";
import type { AppStateTarget, ResumeReason, RetryReason } from "./app-state";
import { getAppClientReconnect } from "./offline-backoff";
import { ensureLocalNetworkPermission } from "./local-network-permission";

export type ConnectionStatus = "idle" | "connecting" | "online" | "offline" | "error";

/** What a HostStore needs from a connection; the fixtures implement it without a daemon. */
export interface HostLink extends AppStateTarget {
  readonly transport: HostTransport;
  status: Accessor<ConnectionStatus>;
  error: Accessor<string | null>;
  serverInfo: Accessor<ServerInfo | null>;
  /** Called on every status change (for owner-less stores; UI should read `status()`). */
  onStatus(listener: (status: ConnectionStatus) => void): () => void;
  /** Called on each server_info, including a later one on the same connection. UI should read `serverInfo()`. */
  onServerInfo?(listener: (info: ServerInfo) => void): () => void;
  /**
   * The serverId the daemon running on this machine reports (tracked), or null when none runs
   * here. `HostStore.isLocal()` compares it with the host's own serverId.
   */
  localServerId?: Accessor<string | null>;
  /**
   * Why the daemon refused this client's password (tracked): "password_required" or
   * "incorrect_password", null otherwise. The host reads "error" and stops retrying until the
   * password changes (host-runtime `authFailureReason`).
   */
  authFailure?: Accessor<DaemonAuthFailureReason | null>;
  /** The route carrying the session while online, 0 the primary (tracked; `HostConnection.activeRouteIndex`). */
  activeRouteIndex?: Accessor<number | null>;
  /** The saved route the session is on, or null while offline (tracked). */
  activeRoute?(): HostRoute | null;
  /** Key faults by route id (tracked; `HostConnection.routeKeyFaults`). */
  routeKeyFaults?: Accessor<RouteKeyFaults>;
  /** Checks and saves an encrypted backup address (`HostConnection.addBackupRoute`). */
  addBackupRoute?(
    input: { address: string; headers?: Readonly<Record<string, string>> },
    options?: { probe?: HostProber },
  ): Promise<HostEntry>;
  connect(): Promise<void>;
  retry(): void;
  close(): Promise<void>;
}

/**
 * What the hello sends as appVersion, and what Settings > Devices shows for this app: the
 * app's own version under the nsh- prefix.
 * Derived from appInfo() -- nsh.json's version for a development build, and what `nsh package`
 * was given (nsh.json's version by default) for a packaged one -- so a version bump cannot leave it stale; a build that gives no version
 * falls back to MIN_DAEMON_VERSION, keeping headless tests on a stable value.
 */
export const APP_VERSION = `nsh-${appInfo().version?.trim() || MIN_DAEMON_VERSION}`;

/**
 * A daemon's `server_info` payload as core's ServerInfo, or null when there is none. Missing
 * fields are normalized: `deleteMovesToTrash` is true only when the daemon reports it.
 */
export function toServerInfo(info: unknown): ServerInfo | null {
  if (!info || typeof info !== "object") return null;
  const payload = info as Record<string, unknown>;
  return {
    serverId: payload.serverId as string,
    hostname: typeof payload.hostname === "string" ? payload.hostname : undefined,
    version: typeof payload.version === "string" ? payload.version : undefined,
    permissions: Array.isArray(payload.permissions) ? (payload.permissions as string[]) : [],
    ...(typeof payload.e2eePublicKey === "string" ? { e2eePublicKey: payload.e2eePublicKey } : {}),
    deleteMovesToTrash: payload.deleteMovesToTrash === true,
  };
}

export interface HostConnectionOptions {
  /**
   * How long a remote host that hasn't answered reads "connecting" after the app opens
   * (`appOpened`) or a phone app comes back (`resume("foreground")`). Default 0: off.
   * `createCore` passes `CONNECTING_AFTER_FOREGROUND_MS`.
   */
  connectingWindowMs?: number;
  /** Builds the transport over a fresh client. Default daemonTransport; tests substitute a fake. */
  createTransport?: (client: DaemonClient) => HostTransport;
}

function notConnected(): Error & { code: string } {
  return Object.assign(new Error("The host is not connected."), { code: "not_connected" });
}

export class HostConnection implements HostLink {
  private readonly statusSignal = signal<ConnectionStatus>("idle");
  private readonly errorSignal = signal<string | null>(null);
  private readonly infoSignal = signal<ServerInfo | null>(null);
  private readonly authFailureSignal = signal<DaemonAuthFailureReason | null>(null);
  private readonly activeRouteIndexSignal = signal<number | null>(null);
  private readonly routeFaultsSignal = signal<RouteKeyFaults>(new Map());
  /** The routes the live client was built with (null for a one-URL client of the local host). */
  private clientRoutes: HostRoutes | null = null;
  private replaceOnConnect = false;
  private readonly listeners = new Set<(status: ConnectionStatus) => void>();
  private client: DaemonClient | null = null;
  private clientUrl = "";
  private inner: HostTransport | null = null;
  private stopStatus: (() => void) | null = null;
  private readonly subscriptions = new Set<{
    demand: EventDemand;
    listener: (frame: EventFrame) => void;
    handle: EventsHandle | null;
  }>();
  private connecting: Promise<void> | null = null;
  private closed = false;

  readonly status: Accessor<ConnectionStatus> = () => this.statusSignal();
  readonly error: Accessor<string | null> = () => this.errorSignal();
  readonly serverInfo: Accessor<ServerInfo | null> = () => this.infoSignal();
  readonly authFailure: Accessor<DaemonAuthFailureReason | null> = () => this.authFailureSignal();
  /** The connected daemon's id (tracked). */
  readonly serverId: Accessor<string | null> = () => this.infoSignal()?.serverId ?? null;
  readonly localServerId: Accessor<string | null> = () => localDaemonServerId();
  /**
   * The route carrying the session while online, as a place in the host's routes: 0 is the primary
   * (tracked; host-runtime `activeRouteIndex`). Null otherwise, and for a route id this client
   * didn't give.
   */
  readonly activeRouteIndex: Accessor<number | null> = () => this.activeRouteIndexSignal();
  /**
   * What Settings shows on a route whose pinned key is in doubt, by route id ("primary",
   * "backup-1", …; tracked). Cleared when the host's routes change.
   */
  readonly routeKeyFaults: Accessor<RouteKeyFaults> = () => this.routeFaultsSignal();

  constructor(
    private readonly entry: () => HostEntry,
    private readonly registry: HostRegistry,
    private readonly options: HostConnectionOptions = {},
  ) {}

  /** The current DaemonClient (null before the first connect). */
  daemonClient(): DaemonClient | null {
    return this.client;
  }

  /** The saved route the session is on, or null while offline (tracked; host-runtime `getActiveRoute`). */
  activeRoute(): HostRoute | null {
    const index = this.activeRouteIndex();
    return index === null ? null : (hostRoutes(this.entry())?.routes[index] ?? null);
  }

  /**
   * Hidden windows get throttled timers, which read as a suspend; and a session on a backup checks
   * its primary only while the app is in front (host-runtime `applyClientVisibility`).
   */
  setVisible(visible: boolean): void {
    this.visible = visible;
    if (!visible) this.closeConnectingWindow();
    this.client?.setSuspendDetection(visible, { verifyBeforeReconnect: true });
    this.client?.setRouteChecksPaused(!visible);
  }
  private visible = true;

  /**
   * The app came back to the front on a phone, or the system woke: a connected socket is checked,
   * and replaced when it has been silent a minute; an offline one dials now, its backoff started
   * over. A host waiting on the user (a refused password, another daemon) stays as it is. Nothing
   * before the first `connect()`.
   */
  resume(reason: ResumeReason = "foreground"): void {
    const client = this.wakeableClient();
    if (!client) return;
    if (reason === "foreground" && !client.isConnected) this.openConnectingWindow();
    client.ensureConnected({ verify: true, restartBackoff: true, resume: true, reason, wake: {} });
  }

  /**
   * Dials now if offline, its backoff started over: the network
   * came back or moved, or the desktop app came to the front. `verifyConnected` also checks a
   * connected socket, which may be gone with the old route.
   */
  retryOffline(reason: RetryReason, options: { verifyConnected?: boolean } = {}): void {
    const client = this.wakeableClient();
    if (!client) return;
    if (client.isConnected) {
      if (options.verifyConnected) client.ensureConnected({ verify: true, reason });
      return;
    }
    client.ensureConnected({ restartBackoff: true, reason, wake: {} });
  }

  /** The client a resume or retry may wake: started, not closed, not waiting on the user. */
  private wakeableClient(): DaemonClient | null {
    if (this.closed || !this.started) return null;
    const client = this.client;
    if (!client) {
      // The first dial failed before it made a client (discovery): try it again.
      if (!this.connecting) void this.connect().catch(() => {});
      return null;
    }
    const status = client.getConnectionState().status;
    if (status === "idle" || status === "disposed" || this.statusSignal() === "error") return null;
    return client;
  }

  private started = false;
  private inConnectingWindow = false;
  private connectingWindowTimer: ReturnType<typeof setTimeout> | null = null;

  /**
   * The app opened in front (its first app state, `Core.setAppState`): for `connectingWindowMs`,
   * a remote host that hasn't answered reads "connecting", not "offline" (host-runtime
   * `setAppVisible` opening the window at start). A Core that never reports app state (fixtures,
   * dev entries, tests) keeps plain statuses.
   */
  appOpened(): void {
    if (!this.closed) this.openConnectingWindow();
  }

  /**
   * For `connectingWindowMs` after the app opens or a phone app comes back, a remote host that
   * hasn't answered reads "connecting", not "offline": the phone's network can come back after the
   * app does (host-runtime `openConnectingWindow`). The local host needs no network.
   */
  private openConnectingWindow(): void {
    const windowMs = this.options.connectingWindowMs ?? 0;
    if (windowMs <= 0 || this.closed || this.entry().kind !== "remote") return;
    if (this.connectingWindowTimer) clearTimeout(this.connectingWindowTimer);
    this.inConnectingWindow = true;
    this.connectingWindowTimer = setTimeout(() => {
      this.connectingWindowTimer = null;
      this.inConnectingWindow = false;
      const client = this.client;
      if (client) this.setStatus(this.mapState(client.getConnectionState()));
    }, windowMs);
    const client = this.client;
    if (client) this.setStatus(this.mapState(client.getConnectionState()));
  }

  private closeConnectingWindow(): void {
    if (this.connectingWindowTimer) clearTimeout(this.connectingWindowTimer);
    this.connectingWindowTimer = null;
    if (!this.inConnectingWindow) return;
    this.inConnectingWindow = false;
    const client = this.client;
    if (client) this.setStatus(this.mapState(client.getConnectionState()));
  }

  /**
   * Checks `address` as an encrypted backup route and saves it after the host's other routes, or
   * re-pins the encrypted primary at that address in place (host-runtime `addBackupRoute`). The
   * host must be online through a route that can vouch for the key (`pinningRouteIssue`): that
   * session reports the daemon key the address pins. The check connects through the address alone,
   * under a client id of its own so the live session stays where it is, and requires the same
   * server id. Failures are `BackupRouteError`s with the reason to show.
   */
  async addBackupRoute(
    input: { address: string; headers?: Readonly<Record<string, string>> },
    options: { probe?: HostProber } = {},
  ): Promise<HostEntry> {
    const entry = this.entry();
    if (entry.kind !== "remote") throw new BackupRouteError("The local host has no backup addresses.");
    const host = hostRoutes(entry);
    const client = this.client;
    const active = this.activeRoute();
    if (!host || !client || this.status() !== "online" || !active) throw new BackupRouteError("Connect to the host first.");
    // The session that reports the key must be one no one in between can answer for, whichever
    // route carries it: an encrypted first address with a changed key is re-added from Tailscale.
    const untrusted = pinningRouteIssue(active);
    if (untrusted) throw new BackupRouteError(untrusted);
    const publicKey = readE2eeRouteSupport(client.getLastServerInfoMessage());
    if (!publicKey) throw new BackupRouteError("Update the host's daemon to add an encrypted backup.");
    const { route, headers } = backupRouteFor(host, input.address, publicKey, input.headers);
    // Refuse what the save would refuse, such as the primary's own address, before the network.
    try {
      withBackupRoute(host, route, headers ?? undefined);
    } catch (error) {
      throw new BackupRouteError(error instanceof Error ? error.message : String(error), { cause: error });
    }
    try {
      const probed = await (options.probe ?? probeHost)({
        url: entry.url,
        retryAfterDenial: true,
        routes: { routes: [route], ...(headers ? { routeHeaders: { [route.id]: headers } } : {}) },
        clientId: createClientId(),
        ...(entry.password ? { password: entry.password } : {}),
      });
      if (probed.serverId !== entry.serverId) throw new BackupRouteMismatchError(probed.serverId);
    } catch (error) {
      throw new BackupRouteError(describeBackupRouteFailure(error), { cause: error });
    }
    return this.registry.saveBackupRoute(entry.id, route, headers ?? undefined);
  }

  onStatus(listener: (status: ConnectionStatus) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  private readonly infoListeners = new Set<(info: ServerInfo) => void>();
  onServerInfo(listener: (info: ServerInfo) => void): () => void {
    this.infoListeners.add(listener);
    return () => this.infoListeners.delete(listener);
  }

  /** Connects (idempotent). Resolves when online; rejects on the first failure (reconnect continues). */
  connect(): Promise<void> {
    if (this.closed) return Promise.reject(new Error("Connection closed."));
    if (this.connecting) return this.connecting;
    this.started = true;
    this.connecting = this.open().finally(() => {
      this.connecting = null;
    });
    return this.connecting;
  }

  /**
   * Rebuilds the client for the entry's current address, password and serverId, then dials (a
   * moved host or a new password). Waits for a connect in flight first.
   */
  reconnect(): Promise<void> {
    this.replaceOnConnect = true;
    this.authFailureSignal.set(null);
    // Route ids are places in the list, so a key fault no longer names the same route.
    this.routeFaultsSignal.set(new Map());
    const run = () => this.connect();
    return this.connecting ? this.connecting.catch(() => {}).then(run) : run();
  }

  /**
   * Re-discovers the endpoint and dials now (a manual retry). A refused password stops every
   * dial until a new one arrives (`reconnect()` clears the refusal): focus and picker retries
   * must not keep offering the daemon the same refused password (host-runtime `authRejected`).
   */
  retry(): void {
    if (this.authFailureSignal()) return;
    void this.connect().catch(() => {});
    this.client?.ensureConnected({ restartBackoff: true, reason: "manual_retry" });
  }

  async close(): Promise<void> {
    this.closed = true;
    if (this.connectingWindowTimer) clearTimeout(this.connectingWindowTimer);
    this.connectingWindowTimer = null;
    this.inConnectingWindow = false;
    this.stopStatus?.();
    this.stopStatus = null;
    for (const sub of this.subscriptions) sub.handle?.release();
    const client = this.client;
    this.client = null;
    this.inner = null;
    this.setStatus("offline");
    await client?.close().catch(() => {});
  }

  /** The stable transport: calls go to the current client; event subscriptions move with it. */
  readonly transport: HostTransport = {
    call: (input, options) => (this.inner ? this.inner.call(input, options) : Promise.reject(notConnected())),
    events: (demand, listener) => {
      const sub = { demand, listener, handle: null as EventsHandle | null };
      this.subscriptions.add(sub);
      sub.handle = this.inner?.events(demand, listener) ?? null;
      return {
        update: (next) => {
          sub.demand = next;
          sub.handle?.update(next);
        },
        release: () => {
          sub.handle?.release();
          this.subscriptions.delete(sub);
        },
      };
    },
    listDirectory: (cwd, path) =>
      this.inner ? this.inner.listDirectory(cwd, path) : Promise.reject(notConnected()),
    statPath: (cwd, path) => this.forward((inner) => inner.statPath(cwd, path)),
    readFile: (cwd, path, maxBytes, onProgress) =>
      this.inner ? this.inner.readFile(cwd, path, maxBytes, onProgress) : Promise.reject(notConnected()),
    uploadFile: (input) => (this.inner ? this.inner.uploadFile(input) : Promise.reject(notConnected())),
    // A list from before a reconnect is stale: Loading until the new client's snapshot.
    observeConnectedClients: (listener) =>
      this.followClient(
        (inner) => inner?.observeConnectedClients?.(listener),
        () => listener({ status: "loading" }),
      ),
    createDirectory: (input) => this.forward((inner) => inner.createDirectory(input)),
    deleteEntry: (input) => this.forward((inner) => inner.deleteEntry(input)),
    getDirectorySuggestions: (input) => this.forward((inner) => inner.getDirectorySuggestions(input)),
    requestDownloadToken: (cwd, path) => this.forward((inner) => inner.requestDownloadToken(cwd, path)),
    subscribeFile: (input, onUpdate) => this.subscribeFile(input, onUpdate),
    gitRepos: (directory, options) => this.forward((inner) => inner.gitRepos(directory, options)),
    gitStatus: (directory) => this.forward((inner) => inner.gitStatus(directory)),
    gitUnreachableCommits: (directory) => this.forward((inner) => inner.gitUnreachableCommits(directory)),
    gitDiff: (input) => this.forward((inner) => inner.gitDiff(input)),
    gitBranches: (directory, options) => this.forward((inner) => inner.gitBranches(directory, options)),
    gitCommits: (directory, options) => this.forward((inner) => inner.gitCommits(directory, options)),
    gitCommitDiff: (directory, sha) => this.forward((inner) => inner.gitCommitDiff(directory, sha)),
    gitStage: (directory, input) => this.forward((inner) => inner.gitStage(directory, input)),
    gitUnstage: (directory, input) => this.forward((inner) => inner.gitUnstage(directory, input)),
    gitDiscard: (directory, input) => this.forward((inner) => inner.gitDiscard(directory, input)),
    gitCommit: (directory, input) => this.forward((inner) => inner.gitCommit(directory, input)),
    gitCheckoutBranch: (directory, input) => this.forward((inner) => inner.gitCheckoutBranch(directory, input)),
    gitStash: (directory, input) => this.forward((inner) => inner.gitStash(directory, input)),
    gitSync: (directory, action) => this.forward((inner) => inner.gitSync(directory, action)),
    eventsState: () => this.inner?.eventsState?.() ?? null,
    // Follow a replaced client (its tunnel starts over).
    onEventsState: (listener) =>
      this.followClient((inner) => inner?.onEventsState?.(listener) ?? (listener(null), () => {})),
    sendHeartbeat: (payload) => this.inner?.sendHeartbeat?.(payload),
    // Follow a replaced client (its heartbeat clock restarts with it).
    subscribeHeartbeatTick: (listener, intervalMs) =>
      this.followClient((inner) => inner?.subscribeHeartbeatTick?.(listener, intervalMs)),
    subscribeConnectionStatus: (listener) =>
      this.followClient((inner) => inner?.subscribeConnectionStatus?.(listener)),
    subscribeCompletionNotifications: (listener) =>
      this.followClient((inner) => inner?.subscribeCompletionNotifications?.(listener)),
    subscribeBoardNotifications: (listener) => this.followClient((inner) => inner?.subscribeBoardNotifications?.(listener)),
    retryEvents: () => this.inner?.retryEvents?.() ?? false,
    downloadBaseUrl: () => (this.clientUrl ? httpOriginOf(this.clientUrl) : null),
  };

  private forward<T>(run: (inner: HostTransport) => Promise<T>): Promise<T> {
    if (!this.inner) return Promise.reject(notConnected());
    return run(this.inner);
  }

  /** A file subscription that moves to a replaced client (its first version arrives as an update). */
  private async subscribeFile(
    input: { cwd: string; path: string },
    onUpdate: (version: FileVersion) => void,
  ): Promise<FileSubscription> {
    if (!this.inner) throw notConnected();
    let current: FileSubscription | null = await this.inner.subscribeFile(input, onUpdate);
    let stopped = false;
    const off = this.onClientChanged(() => {
      const previous = current;
      current = null;
      void previous?.unsubscribe().catch(() => {});
      void this.inner?.subscribeFile(input, onUpdate).then(
        (next) => {
          if (stopped) return void next.unsubscribe().catch(() => {});
          current = next;
          onUpdate(next.initial);
          return undefined;
        },
        () => undefined,
      );
    });
    return {
      initial: current.initial,
      unsubscribe: async () => {
        stopped = true;
        off();
        const subscription = current;
        current = null;
        await subscription?.unsubscribe();
      },
    };
  }

  private readonly clientListeners = new Set<() => void>();
  /** Runs when the first client is installed and whenever another one takes its place. */
  private onClientChanged(listener: () => void) {
    this.clientListeners.add(listener);
    return () => this.clientListeners.delete(listener);
  }

  /** Subscribes through the current client and again through each replaced one; `onReplace` runs between. */
  private followClient(
    subscribe: (inner: HostTransport | null) => (() => void) | undefined,
    onReplace?: () => void,
  ): () => void {
    let stop = subscribe(this.inner) ?? (() => {});
    const off = this.onClientChanged(() => {
      stop();
      onReplace?.();
      stop = subscribe(this.inner) ?? (() => {});
    });
    return () => {
      off();
      stop();
    };
  }

  private async open(): Promise<void> {
    const entry = this.entry();
    let url = entry.url;
    // A saved host's client is bound to its serverId (connected-hosts.md "Reconnecting").
    let expected: string | undefined = entry.kind === "remote" ? entry.serverId : undefined;
    if (entry.kind === "local") {
      const endpoint = await discoverLocalDaemon();
      url = endpoint.url;
      expected = endpoint.serverId;
      this.registry.setLocalUrl(url, endpoint.serverId, endpoint.hostname);
    }
    void refreshLocalDaemonServerId().catch(() => null);
    // A saved host may race its primary and backup routes, so check all of them before dialing.
    if (entry.kind === "remote") {
      try {
        const endpoints = hostRoutes(entry)?.routes.map((route) => route.endpoint) ?? [url];
        for (const endpoint of endpoints) await ensureLocalNetworkPermission(endpoint);
      } catch (error) {
        if (this.closed) throw error;
        this.dropClient();
        this.closeConnectingWindow();
        this.errorSignal.set(error instanceof Error ? error.message : String(error));
        this.setStatus("error");
        throw error;
      }
      // The system prompt can outlive the connection, for example if the host was removed.
      if (this.closed) throw new Error("Connection closed.");
    }
    if (!this.client || this.clientUrl !== url || this.replaceOnConnect) {
      this.replaceOnConnect = false;
      try {
        await this.replaceClient(entry, url, expected);
      } catch (error) {
        // A host with only encrypted addresses while this device's encryption is unavailable: the
        // device's fault, which no retry clears, so it shows as the host's error.
        if (error instanceof E2eeUnavailableError) {
          this.dropClient();
          this.closeConnectingWindow();
          this.errorSignal.set(error.message);
          this.setStatus("error");
        }
        throw error;
      }
    }
    this.setStatus(this.mapState(this.client!.getConnectionState()));
    try {
      await this.client!.connect("launch");
    } catch (error) {
      this.errorSignal.set(this.describeError(error));
      throw error;
    }
  }

  /**
   * Stops and forgets the live client, keeping the subscriptions for the next one (a host that
   * mustn't dial now). The next client sends them a reset, as a replaced one does.
   */
  private dropClient(): void {
    const client = this.client;
    if (!client) return;
    this.stopStatus?.();
    this.stopStatus = null;
    for (const sub of this.subscriptions) {
      sub.handle?.release();
      sub.handle = null;
    }
    this.client = null;
    this.inner = null;
    this.clientUrl = "";
    this.clientRoutes = null;
    this.clientDropped = true;
    this.activeRouteIndexSignal.set(null);
    this.infoSignal.set(null);
    void client.close().catch(() => {});
  }
  private clientDropped = false;

  private async replaceClient(entry: HostEntry, url: string, expected: string | undefined) {
    const previous = this.client;
    const replacing = !!previous || this.clientDropped;
    this.clientDropped = false;
    this.stopStatus?.();
    const clientId = await this.registry.clientId(entry.id);
    const clientInfo = await helloClientInfo();
    // A remote with backups, or an encrypted primary, dials its routes; the local host its endpoint.
    const host = entry.kind === "remote" ? hostRoutes(entry) : null;
    const routed = host && needsRoutes(host) ? routedClientOptions(host, { ...appRoutePlatform(), primaryUrl: url }) : null;
    const remote = entry.kind === "remote";
    // A host with one address dials through the native sockets too (hosts/websocket.ts), as its routes do.
    const sockets = appRoutePlatform().webSocketFactory;
    const client = new DaemonClient({
      ...(routed ?? { url, ...(sockets ? { webSocketFactory: sockets } : {}) }),
      clientId,
      // What the Hoorse app sends; see README.
      clientType: "mobile",
      appVersion: APP_VERSION,
      clientInfo,
      createTextFrameReader: textFrameReaders(),
      ...(entry.kind === "local"
        ? { localCredential: () => readLocalCredential() }
        : entry.password
          ? { password: entry.password }
          : {}),
      connectTimeoutMs: 4000,
      helloTimeoutMs: 4000,
      // Retries widen after two minutes away; a remote's first retry after a foreground comes quickly,
      // since its tunnel may have needed a moment (host-runtime `quickForegroundRetry: tcp`).
      reconnect: { enabled: true, ...getAppClientReconnect(), ...(remote ? { quickForegroundRetry: true } : {}) },
      suppressSendErrors: true,
      logger: this.logger,
    } as never);
    if (expected) client.expectServerId(expected);
    if (!this.visible) {
      client.setSuspendDetection(false, { verifyBeforeReconnect: true });
      client.setRouteChecksPaused(true);
    }
    this.client = client;
    this.previousClientStatus = null;
    this.switchingRoute = false;
    this.clientUrl = url;
    this.clientRoutes = host?.routes ?? null;
    this.activeRouteIndexSignal.set(null);
    this.inner = (this.options.createTransport ?? daemonTransport)(client);
    this.infoSignal.set(null);
    const stopState = client.subscribeConnectionStatus((state) => this.onState(client, state));
    // A later server_info on the same connection updates `serverInfo()`.
    const stopInfo = client.on("status", () => {
      if (client === this.client && client.getConnectionState().status === "connected") this.readServerInfo(client);
    });
    this.stopStatus = () => {
      stopState();
      stopInfo();
    };
    // Move event subscriptions to the new client; listeners re-read everything.
    for (const sub of this.subscriptions) {
      sub.handle?.release();
      if (replacing) sub.listener({ type: "reset", reason: "restart" });
      sub.handle = this.inner.events(sub.demand, sub.listener);
    }
    for (const listener of [...this.clientListeners]) listener();
    void previous?.close().catch(() => {});
  }

  /**
   * The route the live client is on, as a place in the routes it was built with (a later change
   * replaces the client). An id this app didn't give is no route at all: null, never the primary,
   * which would offer pinning a key over it.
   */
  private routeIndexOf(client: DaemonClient): number | null {
    const routeId = client.getActiveRouteId();
    const routes = this.clientRoutes;
    if (routeId === DEFAULT_ROUTE_ID) return !routes || routes.length === 1 ? 0 : null;
    const index = routeIndexOf(routeId);
    return index !== null && routes && index < routes.length ? index : null;
  }

  /** The live client's last reported status, for the connected-to-connecting hop detection. */
  private previousClientStatus: ConnectionState["status"] | null = null;
  /** Mid return-to-primary hop (ROUTE_SWITCH): the host stays online through it. */
  private switchingRoute = false;

  private onState(client: DaemonClient, state: ConnectionState) {
    if (client !== this.client) return;
    const fromStatus = this.previousClientStatus;
    this.previousClientStatus = state.status;
    // The client goes straight from connected to connecting only to return to the primary route
    // (ROUTE_SWITCH): one hello on a socket that already opened. The host stays online through
    // it (no Connecting flicker, the active route stands); any failure arrives as an ordinary
    // disconnect below.
    if (fromStatus === "connected" && state.status === "connecting") {
      this.switchingRoute = true;
      return;
    }
    const switchedRoute = this.switchingRoute && state.status === "connected";
    if (this.switchingRoute && state.status !== "connected") this.switchingRoute = false;
    // After a drop the client redials by itself as often as every 250 ms (daemon-client.ts
    // `nextReconnectDelay`). The host keeps reading Offline, or its error, through those dials and
    // changes on their outcome.
    if (isBackoffDial(state)) return;
    const routeIndex = state.status === "connected" ? this.routeIndexOf(client) : null;
    this.activeRouteIndexSignal.set(routeIndex);
    const routes = this.clientRoutes;
    if (state.status === "connected" && routes) {
      // A session no one in between can answer for reports the daemon's key: check every pin now.
      // It need not be the primary: an encrypted LAN primary is checked from the backup that wins
      // when it fails. A plain LAN session could plant a key, so it checks nothing.
      const winner = routeIndex === null ? undefined : routes[routeIndex];
      if (winner && routes.some(isEncryptedRoute) && pinningRouteIssue(winner) === null)
        this.routeFaultsSignal.set(confirmRouteKeys(this.routeFaultsSignal(), routes, client.getLastServerInfoMessage()));
    }
    if (state.status === "connected") {
      const info = this.readServerInfo(client);
      if (info) {
        // A remote host binds to the first daemon it reached.
        if (this.entry().kind === "remote") client.expectServerId(info.serverId);
        this.registry.recordServerId(this.entry().id, info.serverId);
        void this.registry.recordHostname(this.entry().id, info.hostname).catch(() => {});
      }
      this.errorSignal.set(null);
      this.authFailureSignal.set(null);
      this.closeConnectingWindow();
      // A (re)started local daemon rewrites its pid file.
      void refreshLocalDaemonServerId().catch(() => null);
    } else if (state.status === "disconnected") {
      const auth = client.authFailureReason;
      this.authFailureSignal.set(auth ?? null);
      // The app's connect_failed message for a refused password: "Password required" / "Incorrect password".
      const reason = auth ? new DaemonAuthenticationError(auth).message : (client.lastError ?? state.reason ?? null);
      if (reason) this.errorSignal.set(reason);
    }
    this.setStatus(this.mapState(state));
    if (switchedRoute) {
      this.switchingRoute = false;
      // Subscriptions restored on the new socket; pushes sent during the hop are gone, so data
      // refetches as after any reconnect (the host's online handling re-syncs and bumps its epoch).
      for (const listener of [...this.listeners]) listener("online");
    }
  }

  /** The client's last server_info as core's ServerInfo, set on `serverInfo()`. */
  private readServerInfo(client: DaemonClient): ServerInfo | null {
    const next = toServerInfo(client.getLastServerInfoMessage());
    if (!next) return null;
    this.infoSignal.set(next);
    for (const listener of [...this.infoListeners]) listener(next);
    return next;
  }

  private mapState(state: ConnectionState): ConnectionStatus {
    switch (state.status) {
      case "idle":
        return "idle";
      case "connecting": {
        if (!isBackoffDial(state)) return "connecting";
        // A backoff dial follows a drop and changes nothing shown (`onState`): what the drop showed
        // holds, its Offline read as Connecting while the window is open.
        const shown = this.statusSignal();
        if (shown !== "offline" && shown !== "connecting") return shown;
        return this.inConnectingWindow ? "connecting" : "offline";
      }
      case "connected":
        return "online";
      case "disposed":
        return "offline";
      case "disconnected": {
        const client = this.client;
        if (client && (client.authFailureReason || client.serverMismatch || client.incompatibleProtocol)) return "error";
        return this.inConnectingWindow ? "connecting" : "offline";
      }
    }
  }

  private describeError(error: unknown): string {
    const client = this.client;
    if (client?.authFailureReason) return new DaemonAuthenticationError(client.authFailureReason).message;
    if (client?.serverMismatch) return `A different ${APP_NAME} daemon answered at this address.`;
    if (client?.incompatibleProtocol) return "The daemon speaks an incompatible protocol version.";
    if (error instanceof Error && error.message) return error.message;
    return client?.lastError ?? "Could not connect.";
  }

  private setStatus(status: ConnectionStatus) {
    if (this.statusSignal() === status) return;
    this.statusSignal.set(status);
    for (const listener of [...this.listeners]) listener(status);
  }

  /** The client's logger: route attempts feed the key faults Settings shows. */
  private readonly logger = {
    debug: (obj: object, msg?: string) => {
      if (msg === "DaemonClientAttempt" && obj && typeof obj === "object")
        this.routeFaultsSignal.set(noteRouteAttempt(this.routeFaultsSignal(), Reflect.get(obj, "routes")));
    },
    info: quietLogger.info,
    warn: quietLogger.warn,
    error: quietLogger.error,
  };
}

/** One of the client's own redials after a drop (its reconnect ladder or backoff), not a requested dial. */
function isBackoffDial(state: ConnectionState): boolean {
  return state.status === "connecting" && state.reason === "backoff";
}

// The client logs every reconnect at info; keep warnings and errors.
const quietLogger = {
  debug() {},
  info() {},
  warn(obj: object, msg?: string) {
    console.warn("[daemon-client]", msg ?? "", safeJson(obj));
  },
  error(obj: object, msg?: string) {
    console.error("[daemon-client]", msg ?? "", safeJson(obj));
  },
};

function safeJson(value: unknown) {
  try {
    return JSON.stringify(value).slice(0, 300);
  } catch {
    return String(value);
  }
}
