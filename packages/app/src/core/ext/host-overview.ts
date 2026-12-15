import { signal, type Accessor } from "nsh";
import { ApiError } from "../api";
import type { HostStore } from "../stores/host-store";
import { extDaemon, type DaemonStatus, type ExtDaemon } from "./daemon";
import { ExtResource, HostResources, perHost, type Retainable } from "./resource";
import { restartDaemonFromSettings } from "./settings/daemon-lifecycle";
import { openCodeVersion, type OpenCodeVersion } from "./settings/version";

/** The daemon and the OpenCode version observed through its native tunnel. */
export class HostOverview implements Retainable {
  readonly daemonStatus: ExtResource<DaemonStatus>;
  readonly opencode: ExtResource<OpenCodeVersion | null>;
  private readonly binding: HostResources;
  private readonly restartingSignal = signal(false);
  private readonly restartErrorSignal = signal<string | null>(null);

  constructor(
    readonly host: HostStore,
    private readonly daemon: () => ExtDaemon = () => extDaemon(host),
  ) {
    this.daemonStatus = new ExtResource("daemon status", () => this.daemon().getDaemonStatus());
    this.opencode = new ExtResource("OpenCode status", async (signal) => {
      try {
        const info = await host.api.native<{ version?: unknown }>("GET", "/api/info", { signal });
        if (typeof info?.version !== "string") throw new Error("OpenCode did not report its version.");
        return openCodeVersion(info.version);
      } catch (error) {
        if (error instanceof ApiError && error.code === "opencode_unavailable") return null;
        throw error;
      }
    });
    this.binding = new HostResources(host, [this.daemonStatus, this.opencode]);
  }

  readonly daemonRestarting: Accessor<boolean> = () => this.restartingSignal();
  readonly daemonRestartError: Accessor<string | null> = () => this.restartErrorSignal();

  retain(): () => void {
    return this.binding.retain();
  }

  /** Restarts the daemon and waits for a different worker (up to 10 min). Confirm before calling. */
  async restartDaemon(): Promise<void> {
    if (this.restartingSignal()) return;
    const serverId = this.host.serverId();
    if (!serverId) throw new Error("Host is not connected");
    this.restartErrorSignal.set(null);
    this.restartingSignal.set(true);
    try {
      await restartDaemonFromSettings(serverId, `settings_daemon_restart_${serverId}`, {
        restartServer: (reason) => this.daemon().restartServer(reason),
        getStatus: async () => {
          const status = await this.daemon().getDaemonStatus();
          return { pid: status.pid, serverId: status.serverId, version: status.version ?? null };
        },
      });
      void this.daemonStatus.refresh();
    } catch (error) {
      this.restartErrorSignal.set(error instanceof Error ? error.message : String(error));
      throw error;
    } finally {
      this.restartingSignal.set(false);
    }
  }
}

/** The shared host overview of a host. */
export const hostOverview = perHost((host: HostStore) => new HostOverview(host));
