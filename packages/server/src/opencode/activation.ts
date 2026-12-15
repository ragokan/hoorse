import {
  awaitLocationPlugins,
  LocationActivationTimeoutError,
  type ActivationClock,
} from "opencode-improved/activation";
import { OpenCodeFault, type OpenCodeConnection, type OpenCodeEndpoint } from "./connection.js";

// Observed activation is 2 to 10 s on a loaded single core. The wait ends there; the call that
// follows keeps its own deadline, so the longest a caller waits is this plus that deadline.
const ACTIVATION_WAIT_MS = 20_000;

interface ActivationOptions {
  pluginID?: string;
  signal?: AbortSignal;
  waitMs?: number;
  clock?: ActivationClock;
}

// 2.4.1's model routes answer while a cold Location activates. Native catalog reads wait for
// the first local batch (no pluginID); RPC callers need the requested plugin, which may be in a
// later batch. The plugin's own wait does it, shared by concurrent callers, reading OpenCode's
// inventory through this connection. Never retry the caller's RPC: `rpc.unavailable` can also
// mean a Location closed mid-call.
export async function awaitLocationReady(
  connection: OpenCodeConnection,
  endpoint: OpenCodeEndpoint,
  folder: string,
  { pluginID, signal, waitMs = ACTIVATION_WAIT_MS, clock }: ActivationOptions = {},
): Promise<boolean> {
  try {
    await awaitLocationPlugins({
      base: new URL("/", endpoint.url),
      headers: {},
      directory: folder,
      pluginID: pluginID ?? null,
      signal,
      waitMs,
      clock,
      fetch: (url, init) =>
        connection.fetch(endpoint, url.pathname + url.search, {
          signal: init.signal as AbortSignal,
        }),
    });
  } catch (error) {
    if (error instanceof LocationActivationTimeoutError)
      throw new OpenCodeFault("location_not_ready", error.message);
    throw error;
  }
  return true;
}
