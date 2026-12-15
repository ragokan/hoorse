// Settings → Logs for one host: the daemon's own problem log (`daemon.logs.list`, read while shown
// and after every change), Delete and Clear. Apps no longer report their own problems, so every
// delete and clear names the daemon's log, and there is no client log id.
import { errorMessage } from "../../api";
import type { HostStore } from "../../stores/host-store";
import { extDaemon, type ExtDaemon } from "../daemon";
import { ExtResource, HostResources, perHost, type Retainable } from "../resource";
import type { ClearTarget, HostLogsListing } from "./model";

const DAEMON_LOG = { kind: "daemon" } as const;

/** A near-capacity store can take tens of seconds across a slow relay. */
export const LOGS_LIST_TIMEOUT_MS = 30_000;

export class HostLogs implements Retainable {
  readonly listing: ExtResource<HostLogsListing>;
  private readonly binding: HostResources;

  constructor(
    readonly host: HostStore,
    private readonly daemon: () => ExtDaemon = () => extDaemon(host),
  ) {
    this.listing = new ExtResource("problem logs", async (): Promise<HostLogsListing> => {
      const listing = await this.daemon().listDaemonLogs({ timeout: LOGS_LIST_TIMEOUT_MS });
      // The page reads only the daemon's own log.
      return { daemon: listing.daemon };
    });
    this.binding = new HostResources(host, [this.listing]);
  }

  readonly state = () => this.listing.state();
  /** Connected and showing a current read (tracked). */
  readonly fresh = () => this.host.connected() && this.listing.phase() === "ready";

  retain(): () => void {
    return this.binding.retain();
  }

  refresh() {
    return this.listing.refresh();
  }

  /** Reads now (bound while it runs) and resolves with the listing. */
  load(): Promise<HostLogsListing> {
    const release = this.retain();
    return this.listing.load().finally(release);
  }

  /** Re-reads now even when loaded (Settings Refresh), rejecting with the failure. */
  reload(): Promise<HostLogsListing> {
    const release = this.retain();
    return this.listing.reload().finally(release);
  }

  /** Deletes entries from the host's log, then re-reads. */
  async delete(ids: string[]): Promise<void> {
    await this.daemon().deleteDaemonLogs({ log: DAEMON_LOG, ids });
    await this.listing.refresh();
  }

  /** One clear target (the shown ids, or the whole log), then re-reads. */
  async clear(target: Pick<ClearTarget, "ids">): Promise<void> {
    if (target.ids) await this.daemon().deleteDaemonLogs({ log: DAEMON_LOG, ids: target.ids });
    else await this.daemon().clearDaemonLogs({ log: DAEMON_LOG });
    await this.listing.refresh();
  }
}

/** The shared logs of a host. */
export const hostLogs = perHost((host: HostStore) => new HostLogs(host));

/**
 * Clears across hosts (useClearProblems): every target runs; failures are reported together, named
 * by host label, after the others went through.
 */
export async function clearProblems(
  targets: readonly ClearTarget[],
  resolve: (serverId: string) => { logs: HostLogs; label: string } | undefined,
): Promise<void> {
  const results = await Promise.allSettled(
    targets.map(async (target) => {
      const host = resolve(target.serverId);
      if (!host) throw new Error("Host is not connected");
      await host.logs.clear(target);
    }),
  );
  const errors = results.flatMap((result, index) => {
    if (result.status === "fulfilled") return [];
    const serverId = targets[index]!.serverId;
    return [`${resolve(serverId)?.label ?? serverId}: ${errorMessage(result.reason)}`];
  });
  if (errors.length) throw new Error(`${errors.join("; ")}. Other selected logs were still processed.`);
}
