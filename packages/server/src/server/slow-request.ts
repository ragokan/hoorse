import { requestTimingLevel } from "@hoorse/protocol/request-timing";
import { AsyncLocalStorage } from "node:async_hooks";

/** Keep WebSocket timing in daemon.log from this duration onward. */
const SLOW_REQUEST_THRESHOLD_MS = 500;
/** Request elapsed time alone is not a warning below this duration. */
export const SLOW_RESPONSE_MS = 8_000;

export interface SlowRequestReport {
  level: "info" | "warn" | "error";
  fields: {
    requestType: string;
    durationMs: number;
    downstreamMs?: number;
    daemonMs?: number;
    responseBytes?: number;
  };
}

const BUDGET_WINDOW_MS = 60_000;
const MAX_TIMING_KEYS = 512;

export function diagnosticClientId(value?: string): string | undefined {
  return value === undefined
    ? undefined
    : new Bun.CryptoHasher("sha256")
        .update(`hoorse-request-timing:${value}`)
        .digest("hex")
        .slice(0, 16);
}

/** Bound a daemon's retained latency per operation and severity, regardless of supplied IDs. */
export function createSlowRequestLimiter(now = Date.now) {
  const operations = new Map<string, { at: number; count: number; suppressed: number }>();
  const principals = new Map<string, { at: number; count: number }>();
  const devices = new Map<string, { at: number; count: number }>();
  return (input: {
    client?: string;
    principal?: string;
    operation: string;
    level: SlowRequestReport["level"];
  }): number | undefined => {
    const at = now();
    const key = input.operation + ":" + input.level;
    let operation = operations.get(key);
    const exhausted = operation && at - operation.at >= BUDGET_WINDOW_MS;
    if (!operation || exhausted) {
      if (!operation && operations.size >= MAX_TIMING_KEYS) return undefined;
      const suppressed = operation?.suppressed ?? 0;
      operations.set(key, (operation = { at, count: 0, suppressed }));
    }
    if (operation.count >= 1) {
      operation.suppressed++;
      return;
    }
    function lookup(map: typeof devices, id: string) {
      let bucket = map.get(id);
      if (bucket && at - bucket.at < BUDGET_WINDOW_MS) return bucket;
      if (!bucket && map.size >= MAX_TIMING_KEYS) {
        for (const [entryId, entry] of map)
          if (at - entry.at >= BUDGET_WINDOW_MS) map.delete(entryId);
        if (map.size >= MAX_TIMING_KEYS) return;
      }
      map.set(id, (bucket = { at, count: 0 }));
      return bucket;
    }
    const principal = lookup(principals, (input.principal ?? "unknown") + ":" + input.level);
    const device = lookup(devices, (input.client ?? "unknown") + ":" + input.level);
    if (
      operation.count >= 1 ||
      !principal ||
      principal.count >= 16 ||
      !device ||
      device.count >= 8
    ) {
      operation.suppressed++;
      return;
    }
    operation.count++;
    principal.count++;
    device.count++;
    const suppressed = operation.suppressed;
    operation.suppressed = 0;
    return suppressed;
  };
}

interface RequestTiming {
  active: boolean;
  requestId?: string;
  responseBytes?: number;
}

const requestTimings = new AsyncLocalStorage<RequestTiming>();

export async function trackSlowRequest(input: {
  requestType: string;
  requestId?: string;
  run(): Promise<void>;
  report(slow: SlowRequestReport): void;
}): Promise<void> {
  const startedAt = performance.now();
  const timing: RequestTiming = { active: true, requestId: input.requestId };
  try {
    await requestTimings.run(timing, input.run);
  } finally {
    // A subscription's worker can outlive the request that started it.
    timing.active = false;
    const slow = describeSlowRequest({
      requestType: input.requestType,
      durationMs: performance.now() - startedAt,
      responseBytes: timing.responseBytes,
    });
    if (slow) input.report(slow);
  }
}

/** Counts a correlated reply, not adjacent events or copies sent to several sockets. */
export function recordResponseBytes(payload: unknown, bytes: number): void {
  const timing = requestTimings.getStore();
  if (!timing?.active || !timing.requestId || !payload || typeof payload !== "object") return;
  if ("requestId" in payload && payload.requestId === timing.requestId)
    timing.responseBytes = bytes;
}

/** A connection that takes this long from its socket opening to being admitted is logged. */
const SLOW_CONNECT_THRESHOLD_MS = 1000;

export interface ConnectTimings {
  /** From the socket opening until its hello arrived: the client's and the network's time. */
  helloWaitMs: number;
  /** From the hello arriving until it was admitted: this daemon's password check. */
  admissionMs: number;
}

/**
 * A phone that takes seconds to say hello is not a daemon problem: its JavaScript thread or its
 * network held the hello back. The daemon warns only when its own admission was slow.
 */
export function describeSlowConnect(input: ConnectTimings): {
  level: "info" | "warn";
  fields: ConnectTimings;
} | null {
  const fields = {
    helloWaitMs: Math.round(input.helloWaitMs),
    admissionMs: Math.round(input.admissionMs),
  };
  if (fields.helloWaitMs + fields.admissionMs < SLOW_CONNECT_THRESHOLD_MS) return null;
  return { level: fields.admissionMs >= SLOW_CONNECT_THRESHOLD_MS ? "warn" : "info", fields };
}

export function describeSlowRequest(input: {
  requestType: string;
  durationMs: number;
  responseBytes?: number;
}): SlowRequestReport | null {
  if (input.durationMs < SLOW_REQUEST_THRESHOLD_MS || input.requestType === "opencode.call.request")
    return null;
  const fields = {
    requestType: input.requestType,
    durationMs: Math.round(input.durationMs),
    ...(input.responseBytes !== undefined ? { responseBytes: input.responseBytes } : {}),
  };
  // These wait on SSH or an external usage API and report their own failures.
  if (
    input.requestType === "machine.list.request" ||
    input.requestType === "machine.remote.snapshot.request" ||
    input.requestType === "azure.costs.get.request" ||
    input.requestType === "usage.opendesign.get.request"
  )
    return { level: "info", fields };
  const level = requestTimingLevel(input.durationMs);
  return {
    level: input.durationMs >= SLOW_RESPONSE_MS && level ? level : "info",
    fields: { ...fields, ...(level ? { daemonMs: fields.durationMs, downstreamMs: 0 } : {}) },
  };
}
