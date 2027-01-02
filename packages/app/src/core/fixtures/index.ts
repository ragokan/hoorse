// Fixtures: a Core over fake hosts with synthetic data, for UI work without a daemon.
//
//   const core = createFixtureCore();
//   const host = core.host("local")!;            // folders, sessions in every status
//   fixtureTransport(core).streamTurn(fixtureIds.working);
import { createTailStore, type TailStorage } from "../cache/tail-store";
import { createReplicaStore } from "../cache/replica-store";
import { signal, type Accessor, type Signal } from "nsh";
import { coreFromStores, type Core } from "../core";
import type { ConnectionStatus, HostLink } from "../hosts/connection";
import type { HostEntry } from "../hosts/registry";
import { HostStore } from "../stores/host-store";
import { SidebarPrefs } from "../stores/sidebar";
import type { ServerInfo } from "../types";
import { buildFixture, buildRemoteFixture } from "./data";
import { FakeTransport, type FakeTransportOptions } from "./fake-transport";

export * from "./builders";
export * from "./data";
export * from "./fake-transport";
export * from "./fake-git";
export * from "./work-fixture";

/** A connection that is whatever the test says it is. */
export class FakeLink implements HostLink {
  private readonly statusSignal: Signal<ConnectionStatus>;
  private readonly listeners = new Set<(status: ConnectionStatus) => void>();
  private info: ServerInfo;
  private readonly infoVersion = signal(0);
  private readonly authFailureSignal = signal<"password_required" | "incorrect_password" | null>(null);
  private readonly refusedSignal: Signal<string | null>;

  /** The serverId "this machine's daemon" reports (`HostStore.isLocal()` compares with it). */
  readonly localServerId: Accessor<string | null>;

  constructor(
    readonly transport: FakeTransport,
    options: {
      status?: ConnectionStatus;
      hostname?: string;
      localServerId?: string | null;
      /** The daemon and this app refuse each other for running different releases (`refuse`). */
      refusedDaemonVersion?: string;
      /**
       * The connection carries `daemon.read`: Settings → Host → Devices lists the fake's
       * `connectedClients`. Off by default, so Devices says the connection can't list clients.
       */
      connectedClients?: boolean;
      /** The daemon reports Files' Delete moves entries to the Trash (default false). */
      deleteMovesToTrash?: boolean;
    } = {},
  ) {
    this.statusSignal = signal<ConnectionStatus>(options.status ?? "online");
    const localServerId = options.localServerId ?? null;
    this.localServerId = () => localServerId;
    this.refusedSignal = signal<string | null>(options.refusedDaemonVersion ?? null);
    this.info = {
      serverId: transport.serverId,
      hostname: options.hostname ?? "studio",
      version: "fixture",
      permissions: ["session.read", "session.write", "files.read", ...(options.connectedClients ? ["daemon.read"] : [])],
      deleteMovesToTrash: options.deleteMovesToTrash ?? false,
    };
  }

  /**
   * The daemon's release, refused for not being the app's (an out-of-date test). A fixture host keeps
   * its status and rows, so the callout's host choice can be tested over them.
   */
  refuse(daemonVersion: string) {
    this.refusedSignal.set(daemonVersion);
  }

  /** Sets whether the daemon reports Files' Delete moves entries to the Trash. */
  setDeleteMovesToTrash(deleteMovesToTrash: boolean) {
    if (this.info.deleteMovesToTrash === deleteMovesToTrash) return;
    this.info = { ...this.info, deleteMovesToTrash };
    this.infoVersion.set(this.infoVersion() + 1);
  }

  readonly status: Accessor<ConnectionStatus> = () => this.statusSignal();
  readonly error: Accessor<string | null> = () => {
    if (this.statusSignal() !== "error") return null;
    const auth = this.authFailureSignal();
    return auth === "password_required" ? "Password required" : auth === "incorrect_password" ? "Incorrect password" : "Fixture error";
  };
  readonly authFailure: Accessor<"password_required" | "incorrect_password" | null> = () => this.authFailureSignal();
  readonly refusedDaemonVersion: Accessor<string | null> = () => this.refusedSignal();
  readonly serverInfo: Accessor<ServerInfo | null> = () => {
    this.infoVersion();
    return this.statusSignal() === "online" ? this.info : null;
  };

  onStatus(listener: (status: ConnectionStatus) => void) {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  /** Changes the status (going "online" makes the store re-sync). */
  setStatus(status: ConnectionStatus) {
    if (this.statusSignal() === status) return;
    this.statusSignal.set(status);
    for (const listener of [...this.listeners]) listener(status);
  }

  /** The daemon refuses the password: the host reads "error" with the app's message; null clears it. */
  setAuthFailure(reason: "password_required" | "incorrect_password" | null) {
    this.authFailureSignal.set(reason);
    this.setStatus(reason ? "error" : "online");
  }

  async connect() {
    this.setStatus("online");
  }
  retry() {
    // Mirrors HostConnection.retry: a refused password is not redialed until a new one clears it.
    if (this.authFailureSignal()) return;
    this.setStatus("online");
  }
  async close() {
    this.setStatus("offline");
  }
}

export interface FixtureCoreOptions extends FakeTransportOptions {
  /** The local daemon's hostname, as it reports it (default "studio"). */
  localHostname?: string;
  /** The name this device saved for the local host (default: its hostname, saved on the first connect); "" for none. */
  localLabel?: string;
  /** The fixture clock (defaults to now): relative times read naturally. */
  now?: number;
  /** Add a second host that goes offline after its first sync (default true). */
  offlineHost?: boolean;
  /** The hosts offer the connected clients list (`FakeLink`'s `connectedClients`; default false). */
  connectedClients?: boolean;
  /** Where the local host keeps its chat pages (cache/tail-store.ts; default none). */
  tails?: TailStorage;
  /** Every host's daemon is refused for being this release (default: none, so no out-of-date callout). */
  refusedDaemonVersion?: string;
  /** The hosts report Files' Delete moves entries to the Trash (default false: permanent). */
  deleteMovesToTrash?: boolean;
}

const fixtureCores: Core[] = [];

/** Disposes every fixture Core made since the last call: a test file's afterEach. */
export function disposeFixtureCores(): void {
  for (const core of fixtureCores.splice(0)) core.dispose();
}

/** A Core with a local fixture host (and an offline second host) over fake transports. */
export function createFixtureCore(options: FixtureCoreOptions = {}): Core {
  const now = options.now ?? Date.now();
  const localHostname = options.localHostname ?? "studio";
  const localEntry: HostEntry = { id: "local", kind: "local", label: options.localLabel ?? localHostname, url: "ws://127.0.0.1:3737/ws" };
  const local = new FakeTransport(buildFixture(now), options);
  // The local fixture host plays this Mac's daemon: isLocal() is true for it, false for buildbox.
  const stores = [
    new HostStore("local", () => localEntry, new FakeLink(local, { hostname: localHostname, localServerId: local.serverId, refusedDaemonVersion: options.refusedDaemonVersion, connectedClients: options.connectedClients ?? false, deleteMovesToTrash: options.deleteMovesToTrash ?? false }), {
      tails: options.tails ? createTailStore({ storage: options.tails, key: "local" }) : null,
      replica: options.tails ? createReplicaStore(options.tails, "local") : null,
    }),
  ];
  if (options.offlineHost ?? true) {
    const remoteEntry: HostEntry = { id: "buildbox", kind: "remote", label: "Build box", url: "ws://buildbox.local:3737/ws" };
    const remote = new FakeTransport(buildRemoteFixture(now), { ...options, serverId: "srv_fixture_remote" });
    const link = new FakeLink(remote, { hostname: "buildbox", localServerId: local.serverId, refusedDaemonVersion: options.refusedDaemonVersion, connectedClients: options.connectedClients ?? false, deleteMovesToTrash: options.deleteMovesToTrash ?? false });
    const store = new HostStore("buildbox", () => remoteEntry, link);
    stores.push(store);
    // Show it with last-known data and "Unknown" statuses, like a host that dropped.
    void store.sync().then(() => link.setStatus("offline"));
  }
  const core = coreFromStores({ stores, sidebar: new SidebarPrefs(), fixture: true });
  fixtureCores.push(core);
  return core;
}

/** The fake transport behind a fixture host (default "local"). */
export function fixtureTransport(core: Core, hostId = "local"): FakeTransport {
  const host = core.host(hostId);
  if (!host || !(host.transport instanceof FakeTransport)) throw new Error(`${hostId} is not a fixture host.`);
  return host.transport;
}

/** The fake connection behind a fixture host (to flip it offline/online). */
export function fixtureLink(core: Core, hostId = "local"): FakeLink {
  const host = core.host(hostId);
  if (!host || !(host.link instanceof FakeLink)) throw new Error(`${hostId} is not a fixture host.`);
  return host.link;
}