import { Effect } from "effect";
import { imageBudgetFetch } from "../../media/upstream";
import { pluginService } from "../../runtime/service";

/** Claude Code's whole history arrives here before the budget trims it. */
const MAX_BODY_BYTES = 512 * 1024 * 1024;
/** Hop-by-hop or recomputed: Bun's fetch sets them for the body it sends. */
const DROPPED = ["host", "connection", "keep-alive", "transfer-encoding", "content-length"];

type Transport = (input: string, init: BunFetchRequestInit) => Promise<Response>;
type Serve = (options: Parameters<typeof Bun.serve>[0]) => ReturnType<typeof Bun.serve>;

interface Relay {
  readonly url: string;
  readonly server: ReturnType<typeof Bun.serve>;
  /** The pool host's origin; a config edit changes it for the next request. */
  target: string;
}

// Every Location evaluates its own copy of this module; the relay serves the process.
const key = Symbol.for("opencode-improved.cc-proxy.relay.v1");
const globals = globalThis as typeof globalThis & {
  [key]?: { relay?: Relay; warned?: boolean };
};
const state = () => (globals[key] ??= {});

function unreachable() {
  return Response.json(
    {
      type: "error",
      error: {
        type: "api_error",
        message: "opencode-improved: the remote pool host is unreachable",
      },
    },
    { status: 502 },
  );
}

/**
 * Forwards each request to the pool host unchanged apart from the image budget on Messages
 * bodies: method, path, query and headers (the pool key and session included) go as Claude sent
 * them, and the response, its status, headers and stream come back as the pool host sent them.
 */
export function relayHandler(target: () => string, transport: Transport) {
  return async (request: Request) => {
    const url = new URL(request.url);
    const headers = new Headers(request.headers);
    for (const name of DROPPED) headers.delete(name);
    const bodyless = request.method === "GET" || request.method === "HEAD";
    const body = bodyless ? undefined : new Uint8Array(await request.arrayBuffer());
    try {
      return await transport(target() + url.pathname + url.search, {
        method: request.method,
        headers,
        body,
        signal: request.signal,
        decompress: false,
        redirect: "manual",
      });
    } catch {
      // A cancelled request has no reader left; anything else is the pool host.
      return unreachable();
    }
  };
}

export interface RelayOptions {
  transport?: Transport;
  serve?: Serve;
  warn?: (entry: Record<string, unknown>) => void;
}

/**
 * The URL of this process's loopback relay to `target`, started on first use, or undefined when
 * it cannot start: launches then go straight to the pool host, and a warning says so once.
 */
export function ensureRelay(target: string, o: RelayOptions = {}): string | undefined {
  const current = state();
  if (current.relay) {
    current.relay.target = target;
    return current.relay.url;
  }
  // The plugin service stops the relay when it shuts down; a closed one gets no new relay.
  const service = pluginService();
  if (service.closed) return undefined;
  try {
    const transport = o.transport ?? (imageBudgetFetch() as Transport);
    let address = target;
    const server = (o.serve ?? Bun.serve)({
      hostname: "127.0.0.1",
      port: 0,
      // Seconds, and Bun's longest. A response streams for as long as Claude thinks and the pool
      // host sends a ping well inside that; a stalled upload or a dead stream does not hold the
      // socket forever.
      idleTimeout: 255,
      maxRequestBodySize: MAX_BODY_BYTES,
      fetch: relayHandler(() => address, transport),
    });
    const relay: Relay = {
      url: server.url.origin,
      server,
      get target() {
        return address;
      },
      set target(value) {
        address = value;
      },
    };
    current.relay = relay;
    service.add(stopRelay);
    return relay.url;
  } catch (error) {
    if (!current.warned) {
      current.warned = true;
      const entry = {
        code: "cc-proxy.relay_unavailable",
        message:
          "The image budget relay could not start; Claude sends its requests to the remote pool host directly",
        reason: error instanceof Error ? error.message : String(error),
      };
      if (o.warn) o.warn(entry);
      else Effect.runSync(Effect.logWarning(entry));
    }
    return undefined;
  }
}

/** Stops the relay; launches already pointed at it fail until Claude is launched again. */
export async function stopRelay() {
  const current = state();
  const relay = current.relay;
  current.relay = undefined;
  current.warned = false;
  await relay?.server.stop(true);
}
