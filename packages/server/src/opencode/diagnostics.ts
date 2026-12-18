import { isBlobNotFoundError } from "@opencode/client";
import { requestTimingLevel } from "@hoorse/protocol/request-timing";
import { redactText } from "@hoorse/protocol/problem-log";
import { field } from "@hoorse/protocol/guards";
import { isRpcError } from "@opencode/client";
import type { OpenCodeConnection, OpenCodeLogger } from "./connection.js";
import {
  handlesMissingOpenCodeFolder,
  isOpenCodeAutomationsDisabled,
  isOpenCodeVcsReviewBaseRefusal,
  type OpenCodeCallResponse,
} from "@hoorse/protocol/opencode";
import {
  createSlowRequestLimiter,
  diagnosticClientId,
  SLOW_RESPONSE_MS,
  type SlowRequestReport,
} from "../server/slow-request.js";
import { TransitionDiagnostics } from "./transition-diagnostics.js";

/** One retained incident summary, with bounded ongoing milestones rather than periodic warnings. */
export class EventStreamDiagnostics {
  private attempts = 0;
  private downAt: number | undefined;
  private warned = false;
  private escalated = false;
  private incidentId: string | undefined;
  private lastContext: Record<string, unknown> = {};
  constructor(private readonly connection: OpenCodeConnection) {}

  recovered() {
    const logger = this.connection.logger;
    if (this.downAt !== undefined) {
      // Keep the completed incident in Settings → Logs too. Brief reconnects stay INFO.
      (this.warned ? logger?.warn : (logger?.info ?? logger?.debug))?.call(
        logger,
        {
          ...this.lastContext,
          code: "opencode.events.recovered",
          incidentId: this.incidentId,
          status: "recovered",
          startedAt: new Date(this.downAt).toISOString(),
          downtimeMs: Date.now() - this.downAt,
          attempts: this.attempts,
        },
        this.warned
          ? "OpenCode event stream recovered after a sustained outage"
          : "OpenCode event stream recovered",
      );
    }
    this.downAt = undefined;
    this.warned = false;
    this.escalated = false;
    this.incidentId = undefined;
    this.lastContext = {};
    this.attempts = 0;
  }

  async failed(reason: string): Promise<number> {
    this.attempts++;
    if (this.downAt === undefined) {
      this.downAt = Date.now();
      this.incidentId = crypto.randomUUID();
      const logger = this.connection.logger;
      (logger?.info ?? logger?.debug)?.call(
        logger,
        { code: "opencode.events.down", incidentId: this.incidentId, reason },
        "OpenCode event stream disconnected",
      );
    }
    // A deliberate stop is not an outage; the outage clock starts when the hold lifts.
    if (reason === "opencode_stopped") {
      this.downAt = Date.now();
      return this.attempts;
    }
    const downtimeMs = Date.now() - this.downAt;
    if (downtimeMs < 60_000) return this.attempts;
    if (this.warned && (this.escalated || downtimeMs < 10 * 60_000)) return this.attempts;
    const prolonged = downtimeMs >= 10 * 60_000;
    this.warned = true;
    if (prolonged) this.escalated = true;
    // A healthy authenticated endpoint with a broken SSE route is not an unverified listener.
    this.lastContext =
      reason === "opencode_unavailable" ? await this.connection.unavailableContext() : {};
    this.connection.logger?.warn(
      {
        ...this.lastContext,
        code: "opencode.events.unavailable",
        incidentId: this.incidentId,
        status: "ongoing",
        stage: prolonged ? "prolonged" : "sustained",
        startedAt: new Date(this.downAt).toISOString(),
        reason: this.lastContext.reason ?? reason,
        streamReason: reason,
        attempts: this.attempts,
        downtimeMs,
      },
      prolonged
        ? "OpenCode event stream outage is ongoing. Check OpenCode on this host."
        : "OpenCode event stream remains unavailable",
    );
    return this.attempts;
  }
}

export interface NativeCallTiming {
  requestId: string;
  clientId?: string;
  nativeBodyBytes?: number;
  operation: string;
  route: string;
  refusalReason?: string;
  status: number;
  errorCode: string | null;
  durationMs: number;
  activationWaitMs: number;
  nativeCallMs: number;
  expectedRefusal?: boolean;
  sessionRead?: boolean;
}

const NATIVE_UNAVAILABLE_GRACE_MS = 30_000;
const NATIVE_UNAVAILABLE_MAX_GAP_MS = 60_000;

function failedCall(timing: NativeCallTiming) {
  if (
    timing.expectedRefusal ||
    timing.errorCode === "cancelled" ||
    // Refused because Settings stopped OpenCode, which is not a fault.
    timing.errorCode === "opencode_stopped"
  )
    return false;
  return timing.errorCode !== null || timing.status >= 400;
}
function latencyLevel(timing: NativeCallTiming, failed: boolean): SlowRequestReport["level"] {
  if (
    timing.expectedRefusal ||
    (timing.sessionRead && timing.status === 404 && timing.errorCode === null) ||
    timing.errorCode === "cancelled" ||
    timing.errorCode === "opencode_stopped"
  )
    return "info";
  if (!failed && timing.durationMs < SLOW_RESPONSE_MS) return "info";
  return requestTimingLevel(timing.durationMs) ?? (failed ? "warn" : "info");
}

/**
 * Settings → Logs groups by message, and a call OpenCode failed is not a slow one. A timeout at the
 * call deadline read as `ws_slow_request`, which tells nobody what to do; this names what happened.
 * The code stays in the message so a timeout and an unavailable OpenCode are separate entries.
 */
function failureMessage(timing: NativeCallTiming): string {
  if (timing.errorCode === "ccproxy.unavailable") return "cc-proxy is unavailable on this host";
  if (timing.errorCode === "timeout")
    return `OpenCode did not answer in time: ${timing.operation}. Try again; if this keeps happening, check OpenCode on this host.`;
  if (timing.errorCode === "opencode_unavailable")
    return `OpenCode was not available: ${timing.operation}. Check OpenCode on this host, then try again.`;
  if (timing.errorCode === "location_not_ready")
    return `OpenCode is still activating this folder's plugins: ${timing.operation}`;
  return `OpenCode call failed: ${timing.operation} (${timing.errorCode ?? `HTTP ${timing.status}`}). Retry the action; if it still fails, check OpenCode on this host.`;
}

function expectedRefusalMessage(operation: string) {
  if (operation === "rpc.ccproxy.quota.get") return "cc-proxy is not set up on this host";
  if (operation === "experimental.blob.content")
    return "OpenCode's generated blob is no longer available";
  if (operation === "vcs.diff") return "OpenCode VCS diff exceeds the response size limit";
  if (operation === "vcs.base") return "OpenCode VCS needs a review base";
  if (operation === "session.message.list")
    return "OpenCode message page exceeds the response size limit";
  if (operation === "session.message.get")
    return "OpenCode message exceeds the response size limit";
  if (handlesMissingOpenCodeFolder(operation)) return "The selected folder no longer exists";
  return "Automations are disabled for this folder";
}

function expectedReadRefusal(
  payload: OpenCodeCallResponse["payload"],
  operation: string,
  refusalReason: string | undefined,
): boolean {
  switch (operation) {
    case "vcs.base":
      return isOpenCodeVcsReviewBaseRefusal(payload);
    // Changes explains the cap; timeline reads fall back to a smaller page or a held row.
    case "vcs.diff":
    case "session.message.list":
    case "session.message.get":
      return payload.error?.code === "too_large";
    default:
      return refusalReason === "folder_missing" && handlesMissingOpenCodeFolder(operation);
  }
}

/** Retain failures and representative stalls; lower latency stays in daemon.log. */
export class NativeCallDiagnostics {
  private readonly outcomes: TransitionDiagnostics;
  private readonly allow: ReturnType<typeof createSlowRequestLimiter>;
  // Operation names come from the route table, never from an arbitrary caller string.
  private readonly unavailable = new Map<string, { first: number; last: number }>();
  constructor(
    private readonly logger?: OpenCodeLogger,
    private readonly now = Date.now,
  ) {
    this.outcomes = new TransitionDiagnostics(logger, now);
    this.allow = createSlowRequestLimiter(now);
  }

  result(
    payload: OpenCodeCallResponse["payload"],
    timing: Omit<NativeCallTiming, "requestId" | "status" | "errorCode">,
  ) {
    // A host with no OpenCode Console answers the limits 503 every time, which is normal there. The
    // bridge says once when that changes; the call is neither a fault nor a slow request to retain.
    if (timing.operation === "experimental.usage.limits" && payload.status === 503) return;
    const data = payload.body?.encoding === "json" ? payload.body.data : null;
    const poolRefusal =
      timing.operation === "rpc.ccproxy.quota.get" &&
      payload.status === 400 &&
      isRpcError(data) &&
      data.type === "ccproxy.unavailable"
        ? field(data.data, "code")
        : undefined;
    // Native list has no enabled bit: a session's Location can refuse automations. Aggregate
    // readers must discover that refusal, not retain it as a fault.
    const automationsDisabled =
      timing.operation === "experimental.automation.list" &&
      payload.status === 403 &&
      isOpenCodeAutomationsDisabled(data);
    const blobMissing =
      timing.operation === "experimental.blob.content" &&
      payload.status === 404 &&
      isBlobNotFoundError(data);
    this.record({
      ...timing,
      expectedRefusal:
        poolRefusal === "not_configured" ||
        automationsDisabled ||
        blobMissing ||
        expectedReadRefusal(payload, timing.operation, timing.refusalReason),
      requestId: payload.requestId,
      status: payload.status,
      errorCode:
        poolRefusal === "unavailable" ? "ccproxy.unavailable" : (payload.error?.code ?? null),
    });
  }

  private recordFault(timing: NativeCallTiming) {
    const { operation, status, errorCode, route, refusalReason } = timing;
    const code = `opencode.call.${operation}.${errorCode ?? status}`;
    this.outcomes.record(refusalReason ? `${code}.${refusalReason}` : code, {
      operation,
      status,
      errorCode,
      ...(refusalReason ? { route, refusalReason } : {}),
    });
  }

  private recordAvailability(timing: NativeCallTiming): "info" | undefined {
    if (timing.errorCode !== "opencode_unavailable") {
      if (timing.status > 0 && timing.errorCode === null) this.unavailable.delete(timing.operation);
      return undefined;
    }
    const now = this.now();
    const prior = this.unavailable.get(timing.operation);
    const first =
      prior && now - prior.last < NATIVE_UNAVAILABLE_MAX_GAP_MS
        ? prior.first
        : now - timing.durationMs;
    this.unavailable.set(timing.operation, { first, last: now });
    return now - first < NATIVE_UNAVAILABLE_GRACE_MS ? "info" : undefined;
  }

  record(timing: NativeCallTiming): void {
    if (!this.logger) return;
    const failed = failedCall(timing);
    if (failed) this.recordFault(timing);
    const level = this.recordAvailability(timing) ?? latencyLevel(timing, failed);
    if (
      timing.durationMs < 500 &&
      (level === "info" ||
        (timing.errorCode !== "opencode_unavailable" && timing.errorCode !== "ccproxy.unavailable"))
    )
      return;
    const clientId = diagnosticClientId(timing.clientId);
    // A loaded OpenCode can hold back a whole batch of different routes at once.
    const operation = !failed && level !== "info" ? "opencode.call" : timing.operation;
    const suppressed = this.allow({ client: clientId, operation, level });
    if (suppressed === undefined) return;
    const fields = {
      ...timing,
      requestId: redactText(timing.requestId).slice(0, 96),
      clientId,
      suppressed,
      durationMs: Math.round(timing.durationMs),
      activationWaitMs: Math.round(timing.activationWaitMs),
      nativeCallMs: Math.round(timing.nativeCallMs),
      daemonMs: Math.max(0, Math.round(timing.durationMs - timing.nativeCallMs)),
    };
    let message =
      level !== "info"
        ? `OpenCode answered slowly: ${timing.operation}. If this keeps happening, check OpenCode on this host.`
        : `OpenCode call completed: ${timing.operation}`;
    if (failed) message = failureMessage(timing);
    else if (timing.errorCode === "cancelled")
      message = `OpenCode call cancelled: ${timing.operation}`;
    else if (timing.expectedRefusal) message = expectedRefusalMessage(timing.operation);
    if (level === "info")
      (this.logger.info ?? this.logger.debug).call(this.logger, fields, message);
    else this.logger[level](fields, message);
  }
}
