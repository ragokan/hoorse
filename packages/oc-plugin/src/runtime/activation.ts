import { setTimeout as sleep } from "node:timers/promises";
import { isAbsolute, resolve } from "node:path";
import { DeclaredPlugin, FailedImport, PluginStatuses } from "#aot/src/runtime/runtime.schema.js";

// OpenCode (2.4.x, still 2.5.1) serves model and provider catalogs before activation finishes. Inventory only
// names a plugin after its setup has finished, so poll for that plugin, not for a nonempty list.
// Concurrent callers for one Location/plugin share the wait but keep their own cancel and bound.
const WAIT_MS = 20_000;
// An activation takes 0.4 to 1.4 s, so the inventory is read often at first (each read is a local
// request) and slowly once a wait has run past that. The cadence is a cost, not a contract: a poll
// every 250 ms found a finished activation up to 250 ms late.
const FAST_POLL_MS = 50;
const FAST_POLL_WINDOW_MS = 2_000;
const SLOW_POLL_MS = 250;
const PLUGIN_ID = "opencode-improved";
const checkout = resolve(import.meta.dir, "../..");
/** Where hosts load the plugin from: the live Hoorse checkout, and the clone it replaced. */
const HOST_CHECKOUTS = ["/coding/hoorse-live/packages/oc-plugin", "/coding/opencode-improved"];

export class LocationActivationTimeoutError extends Error {
  constructor() {
    super("OpenCode is still activating this folder's plugins. Try again in a moment.");
    this.name = "LocationActivationTimeoutError";
  }
}

export interface ActivationClock {
  now(): number;
  sleep(ms: number, signal: AbortSignal): Promise<unknown>;
}
const realClock: ActivationClock = {
  now: () => performance.now(),
  sleep: (ms, signal) => sleep(ms, undefined, { signal }),
};

export interface ActivationOptions {
  waitMs?: number;
  clock?: ActivationClock;
}

const key = Symbol.for("opencode-improved.location-activation");
const processState = globalThis as typeof globalThis & {
  [key]?: Map<string, Promise<void>>;
};
const waits = (processState[key] ??= new Map());

export async function awaitLocationPlugins(
  options: {
    // The server's base URL with a trailing slash.
    base: URL;
    headers: Record<string, string>;
    // The Location's directory; none is the server's default Location.
    directory?: string;
    // The plugin to wait for, this one by default; null waits for any plugin row.
    pluginID?: string | null;
    signal?: AbortSignal;
    // Sends the inventory read; Hoorse's daemon passes its own connection's fetch.
    fetch?: (url: URL, init: RequestInit) => Promise<Response>;
  } & ActivationOptions,
): Promise<void> {
  options.signal?.throwIfAborted();
  const waitMs = options.waitMs ?? WAIT_MS;
  const url = new URL("api/plugin", options.base);
  if (options.directory !== undefined)
    url.searchParams.set("location[directory]", options.directory);
  const pluginID = options.pluginID === undefined ? PLUGIN_ID : options.pluginID;
  const id = JSON.stringify([url.href, pluginID]);
  let shared = waits.get(id);
  if (!shared) {
    const started = waitForLocation(
      url,
      options.headers,
      pluginID,
      waitMs,
      options.clock ?? realClock,
      options.fetch ?? ((target, init) => fetch(target, init)),
    ).finally(() => {
      if (waits.get(id) === started) waits.delete(id);
    });
    // A wait every caller has left must not surface as an unhandled rejection.
    started.catch(() => {});
    waits.set(id, started);
    shared = started;
  }
  const bound = AbortSignal.timeout(waitMs);
  const own = options.signal ? AbortSignal.any([options.signal, bound]) : bound;
  const left = Promise.withResolvers<never>();
  const leave = () =>
    left.reject(
      options.signal?.aborted ? options.signal.reason : new LocationActivationTimeoutError(),
    );
  own.addEventListener("abort", leave, { once: true });
  try {
    await Promise.race([shared, left.promise]);
  } finally {
    own.removeEventListener("abort", leave);
  }
}

async function waitForLocation(
  url: URL,
  headers: Record<string, string>,
  pluginID: string | null,
  waitMs: number,
  clock: ActivationClock,
  send: (url: URL, init: RequestInit) => Promise<Response>,
): Promise<void> {
  const started = clock.now();
  const deadline = AbortSignal.timeout(waitMs);
  for (;;) {
    const asked = clock.now();
    let response: Response;
    try {
      response = await send(url, { headers, redirect: "error", signal: deadline });
    } catch {
      if (deadline.aborted) throw new LocationActivationTimeoutError();
      // An unreachable server: the call that follows meets the same failure and names it.
      return;
    }
    if (!response.ok) {
      await response.body?.cancel().catch(() => undefined);
      return;
    }
    let body: unknown;
    try {
      body = await response.json();
    } catch {
      if (deadline.aborted) throw new LocationActivationTimeoutError();
      return;
    }
    // A failed plugin is also a terminal inventory result. Let the requested
    // RPC report the failure, as with an unavailable or invalid inventory read.
    if (!pending(body, pluginID)) return;
    const next = asked + (asked - started < FAST_POLL_WINDOW_MS ? FAST_POLL_MS : SLOW_POLL_MS);
    if (next - started >= waitMs) throw new LocationActivationTimeoutError();
    if (next > clock.now())
      await clock.sleep(next - clock.now(), deadline).catch(() => {
        throw new LocationActivationTimeoutError();
      });
  }
}

export function pending(body: unknown, pluginID: string | null): boolean {
  if (!PluginStatuses.allows(body)) return false;
  return pluginID === null
    ? body.data.length === 0
    : !body.data.some((item) => terminal(item, pluginID));
}

function terminal(item: unknown, pluginID: string): boolean {
  if (DeclaredPlugin.allows(item) && item.id === pluginID) return true;
  // Import failures have no declared ID. Match this checkout or a host's standard absolute
  // one, which can live under another home.
  if (pluginID !== PLUGIN_ID || !FailedImport.allows(item)) return false;
  const path = item.source.path;
  return (
    path === checkout || (isAbsolute(path) && HOST_CHECKOUTS.some((end) => path.endsWith(end)))
  );
}
