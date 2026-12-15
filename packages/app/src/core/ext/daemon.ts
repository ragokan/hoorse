// Daemon-level requests that are not OpenCode calls (they are DaemonClient methods, not
// `transport.call`): machine snapshots, lists and icons, the OpenCode service, daemon status and
// restart, and the host's problem log. The Claude pool reads cc-proxy through the plugin
// (`ext/usage/store.ts`), and apps no longer report their own problems. `extDaemon(host)` gives the live
// implementation over the host's DaemonClient (`HostConnection.daemonClient()`, read at call
// time so a replaced client is picked up); fixtures register a fake with `setExtDaemon`.
import type { DaemonClient } from "../client/daemon-client";
import type { CcProxyCheck, CcProxyQuota } from "@hoorse/protocol/cc-proxy";
import type { AzureCostReport, AzureCostWindow } from "@hoorse/protocol/azure-costs";
import type { MachineEntry, MachineIconResult, MachineSnapshot, MachineSort } from "@hoorse/protocol/machine";
import type { DaemonLogsListResponse, ProblemLogTarget } from "@hoorse/protocol/messages";
import type { OpenDesignQuota } from "@hoorse/protocol/opendesign";
import type { ProblemEntry } from "@hoorse/protocol/problem-log";
import type { HostStore } from "../stores/host-store";

export type { MachineEntry, MachineIconResult, MachineSnapshot, MachineSort, CcProxyCheck, CcProxyQuota };
export type { ProblemEntry, ProblemLogTarget };

export type MachineSnapshotReply = { kind: "snapshot"; snapshot: MachineSnapshot | null };
/** `machine.list`: the host's own Mac and the Macs it reads over SSH. */
export type MachineListReply = { kind: "machines"; machines: MachineEntry[] };
/** `machine.remote.snapshot`: a Mac a host reads over SSH, or why there is no snapshot. */
export type RemoteMachineSnapshotReply = { snapshot: MachineSnapshot | null; reason: string | null };

/** `usage.opendesign.get`: the host's OpenDesign quota, null where the host has no OpenDesign account. */
export type OpenDesignUsageReply = { kind: "quota"; quota: OpenDesignQuota | null };

/** `daemon.get_status` (pid, listen, addresses…) plus the hello's serverId and version. */
export interface DaemonStatus {
  serverId: string;
  version?: string | null;
  pid: number;
  nodePath: string;
  startedAt?: string | null;
  listen: string | null;
  passwordRequired?: boolean;
  addresses?: { address: string; port: number; kind: string; interface: string | null }[];
  [key: string]: unknown;
}

/**
 * `daemon.logs.list` without its requestId. `clients` is optional and never read: the daemon keeps
 * no client logs (the schema makes it optional; the daemon sends `[]`).
 */
export type HostLogsListing = Omit<DaemonLogsListResponse["payload"], "requestId">;

export interface ExtDaemon {
  /** The DaemonClient is connected (not the same as the link status during a handover). */
  connected(): boolean;
  /** The hello's permissions (`daemon.manage`, `automation.manage`…). */
  permissions(): readonly string[];
  /** The hello clientId of this host's connection. */
  clientId(): string | null;
  getMachineSnapshot(sort: MachineSort): Promise<MachineSnapshotReply>;
  listMachines(): Promise<MachineListReply>;
  getRemoteMachineSnapshot(remote: string, sort: MachineSort): Promise<RemoteMachineSnapshotReply>;
  getOpenDesignUsage(options?: { refresh?: boolean }): Promise<OpenDesignUsageReply>;
  getMachineIcon(key: string): Promise<MachineIconResult>;
  /**
   * `azure.costs.get.request`: one window of the host's Azure costs, or null when the host has no usage
   * proxy to read. A refused or failed read throws.
   */
  getAzureCosts(window: AzureCostWindow, options?: { refresh?: boolean }): Promise<AzureCostReport | null>;
  getDaemonStatus(): Promise<DaemonStatus>;
  restartServer(reason?: string): Promise<unknown>;
  listDaemonLogs(options?: { timeout?: number }): Promise<HostLogsListing>;
  deleteDaemonLogs(input: { log: ProblemLogTarget; ids: string[] }): Promise<string[]>;
  clearDaemonLogs(input?: { log?: ProblemLogTarget }): Promise<void>;
}

function notConnected(): Error & { code: string } {
  return Object.assign(new Error("Host is not connected"), { code: "not_connected" });
}

/** The live implementation over whatever DaemonClient `client()` returns now. */
export function liveExtDaemon(client: () => DaemonClient | null): ExtDaemon {
  const require = () => {
    const current = client();
    if (!current || !current.isConnected) throw notConnected();
    return current;
  };
  const strip = <T extends { requestId?: string }>(payload: T): Omit<T, "requestId"> => {
    const { requestId: _requestId, ...rest } = payload;
    return rest;
  };
  return {
    connected: () => client()?.isConnected === true,
    permissions: () => (client()?.getLastServerInfoMessage()?.permissions as string[] | undefined) ?? [],
    // The hello clientId is the client's own config (private in the type, read only).
    clientId: () => (client() as unknown as { config?: { clientId?: string } } | null)?.config?.clientId ?? null,
    getMachineSnapshot: (sort) => require().getMachineSnapshot(sort) as Promise<MachineSnapshotReply>,
    listMachines: () => require().listMachines() as Promise<MachineListReply>,
    getRemoteMachineSnapshot: (remote, sort) => require().getRemoteMachineSnapshot(remote, sort) as Promise<RemoteMachineSnapshotReply>,
    getOpenDesignUsage: (options) => require().getOpenDesignUsage(options) as Promise<OpenDesignUsageReply>,
    getMachineIcon: (key) => require().getMachineIcon(key) as Promise<MachineIconResult>,
    getAzureCosts: (window, options) => require().getAzureCosts(window, options) as Promise<AzureCostReport | null>,
    getDaemonStatus: async () => {
      const current = require();
      const info = current.getLastServerInfoMessage();
      const status = strip(await current.getDaemonStatus()) as DaemonStatus;
      return { ...status, serverId: info?.serverId ?? status.serverId, version: info?.version ?? status.version ?? null };
    },
    restartServer: (reason) => require().restartServer(reason),
    listDaemonLogs: async (options) => strip(await require().listDaemonLogs(options ?? {})) as HostLogsListing,
    deleteDaemonLogs: (input) => require().deleteDaemonLogs(input),
    clearDaemonLogs: (input) => require().clearDaemonLogs(input ?? {}),
  };
}

const registered = new WeakMap<HostStore, ExtDaemon>();
const live = new WeakMap<HostStore, ExtDaemon>();

/** Installs a fake for a host (fixtures). */
export function setExtDaemon(host: HostStore, daemon: ExtDaemon) {
  registered.set(host, daemon);
}

/** The host's daemon requests: the registered fake, else the live DaemonClient's. */
export function extDaemon(host: HostStore): ExtDaemon {
  const fake = registered.get(host);
  if (fake) return fake;
  let daemon = live.get(host);
  if (!daemon) {
    const link = host.link as { daemonClient?: () => DaemonClient | null };
    daemon = liveExtDaemon(() => (typeof link.daemonClient === "function" ? link.daemonClient() : null));
    live.set(host, daemon);
  }
  return daemon;
}

/**
 * The host grants a daemon permission (`daemon.manage`, `automation.manage`, …): the hello's
 * permissions (tracked via the link), or a registered fake's.
 */
export function hostHasPermission(host: HostStore, permission: string): boolean {
  if (!host.connected()) return false;
  const fake = registered.get(host);
  const granted = fake ? fake.permissions() : (host.link.serverInfo()?.permissions ?? []);
  return granted.includes(permission);
}
