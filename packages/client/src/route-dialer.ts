import type { DaemonTransport, DaemonTransportFactory } from "./daemon-client-transport-types.js";
import { describeTransportClose, describeTransportError } from "./daemon-client-transport-utils.js";

export interface DaemonRoute {
  /** Stable connection ID from the app registry. Evidence carries it; never the URL. */
  id: string;
  /** Full ws:// or wss:// URL including the path. */
  url: string;
  /** For example Cloudflare Access service-token headers. */
  headers?: Record<string, string>;
  /**
   * How long after this route starts the next one does, unless this one fails first. Defaults to
   * the dial's stagger. A LAN address opens in milliseconds at home and usually gets no answer at
   * all elsewhere, so it sets a short one and costs little away from home.
   */
  staggerMs?: number;
}

/**
 * The next route starts this long after the previous one, or at once when the previous one fails.
 * A pure race would put most phone resumes on the backup: a healthy cold Tailscale open took
 * 0.6–1.1 s. Tune from recorded per-route open times.
 */
export const ROUTE_STAGGER_MS = 1_000;

export type RouteOutcome = "won" | "failed" | "timeout" | "superseded" | "not_started";

export interface RouteAttemptEvidence {
  routeId: string;
  /** Position in the client's ordered routes; 0 is the primary. */
  index: number;
  outcome: RouteOutcome;
  /** When the route started, from the start of the attempt. */
  startMs: number | null;
  /** How long the route took to open, from its own start. */
  openMs: number | null;
  /** A fixed code, never an address or raw error text. */
  failure?: string;
}

export interface RouteDialClock {
  now(): number;
  setTimeout(callback: () => void, ms: number): unknown;
  clearTimeout(handle: unknown): void;
}

const systemClock: RouteDialClock = {
  now: () => performance.now(),
  setTimeout: (callback, ms) => setTimeout(callback, ms),
  clearTimeout: (handle) => {
    if (isTimerHandle(handle)) clearTimeout(handle);
  },
};

// Timers are objects in Node and Bun and numbers in browsers.
function isTimerHandle(handle: unknown): handle is ReturnType<typeof setTimeout> {
  return typeof handle === "object" || typeof handle === "number";
}

// Browsers report a failed socket as a detail-free error followed by a close. Like the
// single-connection client before routes, wait briefly for the close that describes it.
const GENERIC_ERROR_GRACE_MS = 250;

export type RouteFailureKind = "connect_failed" | "error" | "close" | "timeout";

/** A failed route, by ID: never its URL or headers. */
export interface RouteFailure {
  routeId: string;
  index: number;
  kind: RouteFailureKind;
  /** Fixed evidence code, never an address: `connect_timeout`, `closed_1006`, `e2ee_handshake_failed`… */
  code: string;
  /**
   * Fixed text in the wording the existing classifiers read (`Connection timed out`,
   * `Transport closed (code 1006)`, `ECONNREFUSED`…), never an address.
   */
  reason: string;
}

/** What the transport itself reported. Its text can name the host: never log it. */
export interface RouteFailureDetail {
  reason: string;
  event?: unknown;
}

export interface RouteWin {
  routeId: string;
  index: number;
  /** Open, with every dialer listener removed. The caller owns it. */
  transport: DaemonTransport;
  /** From the route's own start. */
  openMs: number;
}

export interface RouteDialOptions {
  createTransport: (route: DaemonRoute) => DaemonTransport;
  /** Each route's open deadline, from that route's start. */
  openTimeoutMs: number;
  staggerMs?: number;
  clock?: RouteDialClock;
  /** Evidence `startMs` is measured from here, on the clock's scale. Defaults to the dial's start. */
  originMs?: number;
}

export interface RouteDialHandlers {
  /** The first route to open. Called synchronously from that transport's open event, at most once. */
  open(win: RouteWin): void;
  /** Every route failed. Failures are in the order they happened. */
  failed(failures: RouteFailure[]): void;
  /** Each route's failure as it happens, before `failed`. `detail` can name the host. */
  routeFailed?(failure: RouteFailure, detail: RouteFailureDetail): void;
}

type LegState = "idle" | "connecting" | "failing" | "failed" | "won" | "superseded";

interface Leg {
  route: DaemonRoute;
  index: number;
  state: LegState;
  transport: DaemonTransport | null;
  startedAt: number | null;
  openedAt: number | null;
  failure: { kind: RouteFailureKind; detail: RouteFailureDetail } | null;
  deadline: unknown;
  grace: unknown;
  listeners: Array<() => void>;
}

// Platform wording for common socket failures, as fixed evidence codes and the errno text the
// app's connection classifier already reads.
const NETWORK_FAILURES: Array<[RegExp, string, string]> = [
  [/\bECONNREFUSED\b|connection refused/i, "connection_refused", "ECONNREFUSED"],
  [/\b(?:ENETUNREACH|ENETDOWN)\b|network is unreachable/i, "network_unreachable", "ENETUNREACH"],
  [/\bEHOSTUNREACH\b|no route to host/i, "host_unreachable", "EHOSTUNREACH"],
  [/\bETIMEDOUT\b|timed out/i, "connect_timeout", "ETIMEDOUT"],
  [/\bECONNABORTED\b|software caused connection abort/i, "socket_aborted", "ECONNABORTED"],
  [/\bECONNRESET\b|connection reset/i, "connection_reset", "ECONNRESET"],
  [
    /\b(?:ENOTFOUND|EAI_AGAIN)\b|unable to resolve host|name resolution|getaddrinfo/i,
    "dns_failed",
    "ENOTFOUND",
  ],
  [/\bsocket closed\b|\bcanceled\b/i, "closed_locally", "Socket closed"],
];

const E2EE_FAILURES = new Set(["e2ee_handshake_failed", "e2ee_record_rejected"]);

/** Failures the user must act on. A combined failure reports one of these over network failures. */
const ACTIONABLE_FAILURES = new Set([
  "e2ee_handshake_failed",
  "server_mismatch",
  "authentication_failed",
]);

/**
 * Fixed code and text for a transport failure. Only fixed wording passes: E2EE close reasons,
 * close codes, errno names and lower-case error codes such as `authentication_failed`.
 */
export function describeRouteFailure(
  kind: RouteFailureKind,
  event?: unknown,
  rawReason = "",
): { code: string; reason: string } {
  if (kind === "timeout") return { code: "connect_timeout", reason: "Connection timed out" };
  if (kind === "connect_failed") return { code: "connect_failed", reason: "Failed to connect" };
  const record = event && typeof event === "object" ? event : null;
  const eventCode: unknown = record ? Reflect.get(record, "code") : undefined;
  if (kind === "close") {
    const reason: unknown = record ? Reflect.get(record, "reason") : undefined;
    if (typeof reason === "string" && E2EE_FAILURES.has(reason)) return { code: reason, reason };
    if (typeof eventCode === "number" && Number.isInteger(eventCode))
      return { code: `closed_${eventCode}`, reason: `Transport closed (code ${eventCode})` };
    return { code: "transport_closed", reason: "Transport closed" };
  }
  if (typeof eventCode === "string" && /^[a-z][a-z_]{2,40}$/.test(eventCode))
    return { code: eventCode, reason: eventCode };
  const message: unknown = record ? Reflect.get(record, "message") : undefined;
  const text = [eventCode, message, rawReason].filter((part) => typeof part === "string").join(" ");
  for (const [pattern, code, reason] of NETWORK_FAILURES)
    if (pattern.test(text)) return { code, reason };
  return { code: "transport_error", reason: "Transport error" };
}

/** The failure that speaks for a dial: the first one the user must act on, else the last. */
export function pickRouteFailure(failures: readonly RouteFailure[]): RouteFailure | undefined {
  return failures.find((failure) => ACTIONABLE_FAILURES.has(failure.code)) ?? failures.at(-1);
}

export function isActionableRouteFailure(code: string | undefined): boolean {
  return code !== undefined && ACTIONABLE_FAILURES.has(code);
}

function closeQuietly(transport: DaemonTransport, code: number, reason: string): void {
  try {
    transport.close(code, reason);
  } catch {
    // already closing
  }
}

/**
 * One staggered race over ordered routes. Route 0 starts at once; route i+1 starts `staggerMs`
 * after route i or as soon as route i fails. The first route to open wins and the others are
 * closed; each transport closes a socket that opens after its close. Every handler
 * runs synchronously from a transport event or timer.
 */
export class RouteDial {
  private readonly legs: Leg[];
  private readonly clock: RouteDialClock;
  private readonly staggerMs: number;
  private stagger: unknown = null;
  private readonly failures: RouteFailure[] = [];
  private origin: number | null;
  private settled = false;
  private started = false;

  constructor(
    routes: readonly DaemonRoute[],
    private readonly options: RouteDialOptions,
    private readonly handlers: RouteDialHandlers,
  ) {
    if (routes.length === 0) throw new Error("A route dial needs at least one route");
    this.clock = options.clock ?? systemClock;
    this.staggerMs = Math.max(0, options.staggerMs ?? ROUTE_STAGGER_MS);
    this.origin = options.originMs ?? null;
    this.legs = routes.map((route, index) => ({
      route,
      index,
      state: "idle",
      transport: null,
      startedAt: null,
      openedAt: null,
      failure: null,
      deadline: null,
      grace: null,
      listeners: [],
    }));
  }

  start(): void {
    if (this.started) return;
    this.started = true;
    this.origin ??= this.clock.now();
    this.startLeg(0);
  }

  /** Stops the dial and closes every route still connecting. A winner already belongs to the caller. */
  cancel(code = 1001, reason = "Reconnecting"): void {
    if (this.settled) return;
    this.settled = true;
    this.clearStagger();
    for (const leg of this.legs) {
      if (leg.state === "failing") this.finalize(leg);
      if (leg.state === "connecting") this.supersede(leg, code, reason);
    }
  }

  evidence(): RouteAttemptEvidence[] {
    const origin = this.origin ?? 0;
    return this.legs.map((leg) => {
      let outcome: RouteOutcome = "superseded";
      if (leg.state === "won") outcome = "won";
      else if (leg.state === "idle") outcome = "not_started";
      else if (leg.state === "failed")
        outcome = leg.failure?.kind === "timeout" ? "timeout" : "failed";
      return {
        routeId: leg.route.id,
        index: leg.index,
        outcome,
        startMs: leg.startedAt === null ? null : Math.max(0, Math.round(leg.startedAt - origin)),
        openMs:
          leg.startedAt === null || leg.openedAt === null
            ? null
            : Math.max(0, Math.round(leg.openedAt - leg.startedAt)),
        ...(leg.state === "failed" && leg.failure ? { failure: this.describe(leg).code } : {}),
      };
    });
  }

  private describe(leg: Leg): RouteFailure {
    const failure = leg.failure ?? {
      kind: "error" as const,
      detail: { reason: "Transport error" },
    };
    return {
      routeId: leg.route.id,
      index: leg.index,
      kind: failure.kind,
      ...describeRouteFailure(failure.kind, failure.detail.event, failure.detail.reason),
    };
  }

  private startLeg(index: number): void {
    const leg = this.legs[index];
    if (!leg || leg.state !== "idle" || this.settled) return;
    leg.state = "connecting";
    leg.startedAt = this.clock.now();
    this.clearStagger();
    const next = this.legs[index + 1];
    if (next) {
      this.stagger = this.clock.setTimeout(
        () => {
          this.stagger = null;
          this.startLeg(next.index);
        },
        Math.max(0, leg.route.staggerMs ?? this.staggerMs),
      );
    }
    let transport: DaemonTransport;
    try {
      transport = this.options.createTransport(leg.route);
    } catch (error) {
      leg.failure = {
        kind: "connect_failed",
        detail: {
          reason: error instanceof Error ? error.message : "Failed to connect",
          event: error,
        },
      };
      this.finalize(leg);
      return;
    }
    leg.transport = transport;
    leg.deadline = this.clock.setTimeout(
      () => {
        leg.deadline = null;
        if (leg.state === "connecting")
          leg.failure = { kind: "timeout", detail: { reason: "Connection timed out" } };
        this.finalize(leg, 1001, "Connection timed out");
      },
      Math.max(1, this.options.openTimeoutMs),
    );
    leg.listeners = [
      transport.onOpen(() => this.opened(leg)),
      transport.onClose((event) => {
        if (leg.state !== "connecting" && leg.state !== "failing") return;
        leg.failure = { kind: "close", detail: { reason: describeTransportClose(event), event } };
        this.finalize(leg, null);
      }),
      transport.onError((event) => {
        if (leg.state !== "connecting") return;
        const reason = describeTransportError(event);
        leg.failure = { kind: "error", detail: { reason, event } };
        if (reason !== "Transport error") {
          this.finalize(leg);
          return;
        }
        // The route is dead either way: start the next one now and let a close describe it.
        leg.state = "failing";
        leg.grace = this.clock.setTimeout(() => {
          leg.grace = null;
          this.finalize(leg);
        }, GENERIC_ERROR_GRACE_MS);
        this.startNextAfter(leg);
      }),
    ];
  }

  private opened(leg: Leg): void {
    if (leg.state !== "connecting" || this.settled || !leg.transport) return;
    this.settled = true;
    leg.state = "won";
    leg.openedAt = this.clock.now();
    this.clearLegTimers(leg);
    this.removeListeners(leg);
    this.clearStagger();
    for (const other of this.legs) {
      if (other === leg) continue;
      if (other.state === "failing") this.finalize(other);
      if (other.state === "connecting") this.supersede(other, 1000, "Another route opened");
    }
    this.handlers.open({
      routeId: leg.route.id,
      index: leg.index,
      transport: leg.transport,
      openMs: Math.max(0, leg.openedAt - (leg.startedAt ?? leg.openedAt)),
    });
  }

  private supersede(leg: Leg, code: number, reason: string): void {
    leg.state = "superseded";
    this.clearLegTimers(leg);
    this.removeListeners(leg);
    if (leg.transport) closeQuietly(leg.transport, code, reason);
  }

  /** Records a failed route. `closeCode: null` means the transport already closed. */
  private finalize(leg: Leg, closeCode: number | null = 1001, closeReason = "Reconnecting"): void {
    if (leg.state !== "connecting" && leg.state !== "failing") return;
    leg.state = "failed";
    this.clearLegTimers(leg);
    this.removeListeners(leg);
    if (leg.transport && closeCode !== null) closeQuietly(leg.transport, closeCode, closeReason);
    leg.failure ??= { kind: "error", detail: { reason: "Transport error" } };
    if (this.settled) return;
    const failure = this.describe(leg);
    this.failures.push(failure);
    this.handlers.routeFailed?.(failure, leg.failure.detail);
    if (this.settled) return;
    this.startNextAfter(leg);
    if (this.settled) return;
    if (this.legs.every((entry) => entry.state === "failed")) {
      this.settled = true;
      this.clearStagger();
      this.handlers.failed([...this.failures]);
    }
  }

  private startNextAfter(leg: Leg): void {
    const next = this.legs[leg.index + 1];
    if (next?.state === "idle") this.startLeg(next.index);
  }

  private clearStagger(): void {
    if (this.stagger === null) return;
    this.clock.clearTimeout(this.stagger);
    this.stagger = null;
  }

  private clearLegTimers(leg: Leg): void {
    if (leg.deadline !== null) this.clock.clearTimeout(leg.deadline);
    if (leg.grace !== null) this.clock.clearTimeout(leg.grace);
    leg.deadline = null;
    leg.grace = null;
  }

  private removeListeners(leg: Leg): void {
    for (const remove of leg.listeners.splice(0)) {
      try {
        remove();
      } catch {
        // no-op
      }
    }
  }
}

/** Opens one route with the client's factory, passing the route's headers. */
export function routeTransport(
  route: DaemonRoute,
  factory: DaemonTransportFactory,
): DaemonTransport {
  return factory({ url: route.url, headers: route.headers ?? {} });
}

export interface DialRoutesOptions extends Omit<RouteDialOptions, "createTransport"> {
  transportFactoryForRoute: (route: DaemonRoute) => DaemonTransportFactory;
  signal?: AbortSignal;
}

export interface DialRoutesResult extends RouteWin {
  routes: RouteAttemptEvidence[];
}

/**
 * Every route failed. `code` is the failure that speaks for the attempt: one the user must act on,
 * such as `e2ee_handshake_failed`, over network failures and timeouts. `routes` has each route's
 * fixed failure code. Carries no URL, header or transport text.
 */
export class RouteDialError extends Error {
  constructor(
    readonly code: string,
    readonly routes: RouteAttemptEvidence[],
  ) {
    super("Every route failed");
    this.name = "RouteDialError";
  }
}

/**
 * The staggered race as a promise, for a caller that sends nothing until a route opens.
 * Aborting closes every route still connecting; a route that already won is the caller's.
 */
export function dialRoutes(
  routes: readonly DaemonRoute[],
  options: DialRoutesOptions,
): Promise<DialRoutesResult> {
  const { transportFactoryForRoute, signal, ...dialOptions } = options;
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(signal.reason ?? new Error("Route dial aborted"));
      return;
    }
    const abort = () => {
      dial.cancel(1000, "Route dial aborted");
      reject(signal?.reason ?? new Error("Route dial aborted"));
    };
    const dial = new RouteDial(
      routes,
      {
        ...dialOptions,
        createTransport: (route) => routeTransport(route, transportFactoryForRoute(route)),
      },
      {
        open: (win) => {
          signal?.removeEventListener("abort", abort);
          resolve({ ...win, routes: dial.evidence() });
        },
        failed: (failures) => {
          signal?.removeEventListener("abort", abort);
          reject(
            new RouteDialError(
              pickRouteFailure(failures)?.code ?? "transport_error",
              dial.evidence(),
            ),
          );
        },
      },
    );
    signal?.addEventListener("abort", abort, { once: true });
    dial.start();
  });
}
