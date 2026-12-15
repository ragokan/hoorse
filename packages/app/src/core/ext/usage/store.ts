// Settings → Usage: the Claude pool (cc-proxy quota and account check through the plugin, live on its
// events), read from opencode-improved's in-process cc-proxy.
import type { Accessor } from "nsh";
import { CcProxyCheckSchema, CcProxyQuotaSchema, type CcProxyQuota } from "@hoorse/protocol/cc-proxy";
import type { HostStore } from "../../stores/host-store";
import { pluginRpc } from "../config";
import { hostHasPermission } from "../daemon";
import { ExtResource, HostResources, perHost, type ReadState, type Retainable } from "../resource";

/** opencode-improved relays each cc-proxy event (quota, account, session.switch, retry) once. */
export const CLAUDE_POOL_EVENT = "rpc.opencode-improved.ccproxy.event";
const CLAUDE_POOL_EVENTS: ReadonlySet<string> = new Set([CLAUDE_POOL_EVENT]);

/**
 * The Claude pool is read from opencode-improved's cc-proxy (`ccproxy.quota.get`). Each pool event
 * makes the read stale, including the event the plugin sends when the pool starts.
 */
export class ClaudePool implements Retainable {
  readonly quota: ExtResource<CcProxyQuota>;
  private readonly binding: HostResources;

  constructor(readonly host: HostStore) {
    this.quota = new ExtResource("Claude pool", async (signal) =>
      CcProxyQuotaSchema.assert(await pluginRpc<unknown>(host.api, "ccproxy.quota.get", {}, { signal })),
    );
    this.binding = new HostResources(host, [this.quota], { events: CLAUDE_POOL_EVENTS });
  }

  readonly state: Accessor<ReadState<CcProxyQuota>> = () => this.quota.state();
  /** Whether this connection may run Check, which can renew a login (`daemon.manage`, tracked). */
  readonly canManage: Accessor<boolean> = () => hostHasPermission(this.host, "daemon.manage");

  retain(): () => void {
    return this.binding.retain();
  }

  refresh(): Promise<void> {
    return this.quota.refresh();
  }

  /** Checks one account (`ccproxy.accounts.check`), re-reads, and rejects unless it succeeded. */
  async check(accountID: string): Promise<void> {
    const result = CcProxyCheckSchema.assert(await pluginRpc<unknown>(this.host.api, "ccproxy.accounts.check", { accountID }));
    await this.quota.refresh();
    if (!result.ok) throw new Error("Account check did not succeed");
  }
}

/** The shared Claude pool of a host. */
export const claudePool = perHost((host: HostStore) => new ClaudePool(host));
