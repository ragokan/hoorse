import type { Plugin, Rpc } from "@opencode/plugin";
import type { RpcCallContext, RpcHandlers, RpcRegistration } from "@opencode/plugin/promise/rpc";
import { isRecord } from "../../shared/record";
import { reportProblem } from "../../runtime/problems";
import { activeProxyPool, observeProxyPool, readyProxyPool } from "./lifecycle";
import type { ProxyPool } from "./external";
import { followRemotePool, readRemotePool, remotePoolOf } from "./remote";
import { CcProxyCheckOutput, CcProxyQuotaOutput } from "#aot/src/accounts/claude/ccproxy.schema.js";

// UI reads of the in-process pool for Hoorse's Claude pool card and usage meter. The shapes are
// cc-proxy's own `/cc/v1/quota` and `/cc/v1/accounts/:id/check` replies (cc-proxy `api.ts`),
// declared once in ccproxy.schema.ts, which Hoorse's protocol re-exports.

type Pool = Pick<ProxyPool, "quota" | "check" | "subscribe" | "refresh">;
type PoolEvent = Parameters<Parameters<Pool["subscribe"]>[0]>[0];

type RemotePool = Pick<Pool, "quota" | "check" | "refresh">;

/** Where the RPC finds the pool. Unit fixtures replace it. */
export interface ProxyPoolSource {
  active(): Pool | undefined;
  ready(timeoutMs: number): Promise<Pool | "off" | "failed">;
  observe(listener: () => void): () => void;
  /** One read of the pool host when `root` uses a remote pool; undefined when it does not. */
  remote?(root: string): Promise<RemotePool | "failed"> | undefined;
  /**
   * Follows the pool host when `root` uses a remote pool, calling `changed` when its status
   * moves, and returns the stop; undefined when it does not.
   */
  followRemote?(root: string, changed: () => void): (() => void) | undefined;
}
const ownedPool: ProxyPoolSource = {
  active: activeProxyPool,
  ready: readyProxyPool,
  observe: observeProxyPool,
  remote(root) {
    const remote = remotePoolOf(root);
    return remote && readRemotePool(root, remote).catch(() => "failed" as const);
  },
  followRemote(root, changed) {
    const remote = remotePoolOf(root);
    return remote && followRemotePool(root, remote, changed);
  },
};

/** How long a read waits for a proxy that is still starting before it reports `unavailable`. */
const STARTING_WAIT_MS = 5_000;

const errors = {
  "ccproxy.unavailable": {
    type: "object",
    required: ["code"],
    additionalProperties: false,
    // not_configured: no `ccProxyRoot`. unavailable: the proxy is not running in this process.
    // not_found: Check named an account the pool does not have.
    properties: { code: { enum: ["not_configured", "unavailable", "not_found"] } },
  },
} as const;
const methods = {
  "ccproxy.quota.get": {
    input: { type: "object", additionalProperties: false },
    output: CcProxyQuotaOutput,
    errors,
  },
  "ccproxy.accounts.check": {
    input: {
      type: "object",
      additionalProperties: false,
      required: ["accountID"],
      properties: { accountID: { type: "string", minLength: 1, maxLength: 256 } },
    },
    output: CcProxyCheckOutput,
    errors,
  },
} as const;
const events = {
  // cc-proxy's own event: quota, account, session.switch or retry. Dates are epoch milliseconds.
  // On a remote pool host it is `quota`, sent when the pool host's status changes.
  "ccproxy.event": {
    schema: {
      type: "object",
      required: ["type", "at"],
      properties: {
        type: { enum: ["quota", "account", "session.switch", "retry"] },
        at: { type: "number" },
      },
    },
  },
} as const;
interface Definition {
  id: "opencode-improved";
  methods: typeof methods;
  events: typeof events;
}
type Call = RpcCallContext<(typeof methods)["ccproxy.quota.get"]>;

const MESSAGES = {
  not_configured: "cc-proxy is not set up on this host",
  unavailable: "cc-proxy is unavailable on this host",
  not_found: "Unknown cc-proxy account",
} as const;

// Every Location registers this plugin, but the pool is process-wide: one registration relays
// its events, so a viewer gets each once. Another takes over when that Location closes.
const relayKey = Symbol.for("opencode-improved.cc-proxy.events.v1");
interface Relay {
  source: ProxyPoolSource;
  registrations: Set<RpcRegistration<Rpc.PortableDefinition>>;
  /** The configured `ccProxyRoot`, the same in every Location. */
  root?: string;
  pool?: Pool;
  unsubscribe?: () => void;
  unobserve?: () => void;
  /** Stops following a remote pool host; null once the root turned out to have none. */
  unfollow?: (() => void) | null;
}
const globals = globalThis as typeof globalThis & { [relayKey]?: Relay };
function relayEvent(relay: Relay, event: unknown) {
  const [registration] = relay.registrations;
  registration?.events.emit("ccproxy.event", event).catch(() => {
    reportProblem({
      code: "cc-proxy.events",
      message: "A cc-proxy event could not be delivered",
    });
  });
}
function syncRelay(relay: Relay) {
  // A remote pool host has no pool in this process: its status changes stand in for its events.
  if (!relay.registrations.size) {
    relay.unfollow?.();
    relay.unfollow = undefined;
  } else if (relay.unfollow === undefined && relay.root !== undefined)
    relay.unfollow =
      relay.source.followRemote?.(relay.root, () =>
        relayEvent(relay, { type: "quota", at: Date.now() }),
      ) ?? null;
  const pool = relay.registrations.size ? relay.source.active() : undefined;
  if (pool === relay.pool) return;
  relay.unsubscribe?.();
  relay.unsubscribe = undefined;
  relay.pool = pool;
  if (!pool) return;
  relay.unsubscribe = pool.subscribe((event: PoolEvent) => relayEvent(relay, event));
  // A pool that just started, or ran before anyone registered, is news to a reader that found
  // none: one quota event makes it read again.
  relayEvent(relay, { type: "quota", at: Date.now() });
}

/** The pool this host reads, or why it has none. */
export async function resolvePool(
  options: Plugin.Context["options"],
  source: ProxyPoolSource = ownedPool,
): Promise<Pool | RemotePool | "not_configured" | "unavailable"> {
  if (options.ccProxyRoot === undefined) return "not_configured";
  const root = typeof options.ccProxyRoot === "string" ? options.ccProxyRoot : undefined;
  // A remote pool host has no pool or events of its own: each read asks the pool host.
  const remote = root === undefined ? undefined : source.remote?.(root);
  const running = remote ? await remote : await source.ready(STARTING_WAIT_MS);
  if (typeof running === "string") return "unavailable";
  // A pool in another process is read each time, so its quota is as new as the read.
  try {
    await running.refresh?.();
  } catch {
    return "unavailable";
  }
  return running;
}

export function createCcProxyRpc(ctx: Pick<Plugin.Context, "options">, source = ownedPool) {
  const root = typeof ctx.options.ccProxyRoot === "string" ? ctx.options.ccProxyRoot : undefined;
  async function pool(call: Call) {
    const running = await resolvePool(ctx.options, source);
    return typeof running === "string" ? failure(call, running) : running;
  }
  function failure(call: Call, code: keyof typeof MESSAGES) {
    return call.error("ccproxy.unavailable", MESSAGES[code], { code });
  }
  const handlers: RpcHandlers<Rpc.PortableDefinition> = {
    async "ccproxy.quota.get"(_input, call) {
      const running = await pool(call);
      return "quota" in running ? running.quota() : running;
    },
    async "ccproxy.accounts.check"(input: unknown, call) {
      const running = await pool(call);
      if (!("check" in running)) return running;
      const id = isRecord(input) ? input.accountID : undefined;
      const account = running.quota().accounts.find((item) => item.id === id);
      if (!account) return failure(call, "not_found");
      return running.check(account.id);
    },
  } satisfies RpcHandlers<Definition>;
  let registered: RpcRegistration<Rpc.PortableDefinition> | undefined;
  return {
    methods,
    handlers,
    events,
    onRegistered(registration: RpcRegistration<Rpc.PortableDefinition>) {
      const relay = (globals[relayKey] ??= { source, registrations: new Set() });
      relay.root ??= root;
      registered = registration;
      relay.registrations.add(registration);
      relay.unobserve ??= relay.source.observe(() => syncRelay(relay));
      syncRelay(relay);
    },
    close() {
      const relay = globals[relayKey];
      if (!registered || !relay) return;
      relay.registrations.delete(registered);
      registered = undefined;
      syncRelay(relay);
    },
  };
}
