import { readFile } from "node:fs/promises";
import { SwitchEvent } from "#aot/src/accounts/claude/claude.schema.js";
import { Cause, Duration, Effect, Schedule } from "effect";
import type { Plugin } from "@opencode/plugin";
import type { SessionContext } from "@opencode/plugin/promise/session";
import { assertIsolatedRoot, assertIsolatedUrl } from "cc-proxy/control";
import { createCleanup } from "../../runtime/cleanup";
import { scopedPromise } from "../../runtime/promise";
import { sseReader } from "../../runtime/sse";
import { unrefTimers } from "cc-proxy/control";
import {
  problemTransition,
  type Diagnostic,
  type DiagnosticStage,
  type FixedReason,
} from "../../runtime/diagnostics";

const TURN = "turnID";

/**
 * The `prompt` hook stamps each prompt's stored message with its own ID. A context hook's messages
 * carry the stored message's metadata, so the stamp tells a typed prompt from the synthetic, shell and
 * skill messages that read as user input too, with no read of the session's history.
 */
export function stampTurn(event: {
  readonly messageID: string;
  metadata?: Record<string, unknown> | undefined;
}) {
  event.metadata = { ...event.metadata, [TURN]: event.messageID };
}

/**
 * The prompt a model step answers, from the messages its context hook was handed: the newest stamped
 * prompt behind the last assistant message. The hook's messages are the model's, so they keep no idle
 * records and the assistant that ended a turn is the boundary. A step inside a tool loop, behind an
 * assistant whose calls OpenCode ran itself and Claude still holds, has no turn.
 */
export function userTurn(messages: SessionContext["messages"]) {
  let turn: string | undefined;
  for (let i = messages.length - 1; i >= 0; i--) {
    const message = messages[i]!;
    if (message.role === "assistant") {
      // Steering may follow this assistant while its tool results are still parked in Claude.
      if (message.content.some((part) => part.type === "tool-call" && !part.providerExecuted))
        return;
      return turn;
    }
    const stamp = message.metadata?.[TURN];
    if (turn === undefined && typeof stamp === "string") turn = stamp;
  }
  return turn;
}

export function sessionGenerations() {
  const generations = new Map<string, { generation: number; pending: boolean; turn?: string }>();
  let connected = false;
  return {
    get(sessionID: string, turn?: string) {
      const state = generations.get(sessionID) ?? { generation: 0, pending: false };
      generations.set(sessionID, state);
      if (turn && state.turn !== turn) {
        state.turn = turn;
        if (state.pending || !connected) state.generation++;
        state.pending = false;
      }
      return state.generation;
    },
    invalidate(online = false) {
      connected = online;
      for (const state of generations.values()) {
        state.pending = online;
        // A lost proxy transport cannot finish the retained turn. Reconnects can wait.
        if (!online) state.generation++;
      }
    },
    event(value: unknown) {
      if (!SwitchEvent.allows(value) || !generations.has(value.sessionKey)) return;
      generations.get(value.sessionKey)!.pending = true;
    },
  };
}

/**
 * How long the cc-proxy event stream may stay down before it is a stored problem. OpenCode and
 * cc-proxy start in no fixed order, so a refused connection while the proxy comes up is not a
 * problem worth keeping. `ccProxyEventsGraceMs` shortens it for fixtures that need an outage to
 * outlast it; anything that is not a finite, non-negative number keeps the default.
 */
export const defaultEventsGraceMs = 30_000;
export function eventsGraceMs(options: Plugin.Context["options"]) {
  const value = options.ccProxyEventsGraceMs;
  return typeof value === "number" && Number.isFinite(value) && value >= 0
    ? value
    : defaultEventsGraceMs;
}

/** The proxy answers an event request at once, so a longer silence is a stalled listener. */
export const defaultEventsHeaderTimeoutMs = 15_000;
/** The proxy sends a heartbeat every 15 s (`server/sse.ts`): three missed ones end the stream. */
export const defaultEventsIdleTimeoutMs = 45_000;

function bounded(value: number | undefined, fallback: number) {
  return value !== undefined && Number.isFinite(value) && value > 0 ? value : fallback;
}

/** A frame this big is not a switch notice: it ends the stream. The proxy sends a few hundred bytes. */
const MAX_FRAME_CHARS = 64 * 1024;
const MAX_RECONNECT_MS = 30_000;

/** What one attempt knows when it fails: where it was, and the fixed reason if there is one. */
interface Attempt {
  stage: DiagnosticStage;
  reason?: FixedReason;
  /** The proxy delivered an event, so the connection worked and the next wait starts over. */
  delivered: boolean;
}

const cancelReader = (reader: ReadableStreamDefaultReader<Uint8Array>) =>
  Effect.promise(() => reader.cancel().catch(() => {}));

/** Foreign promise work keeps its own error identity, which the diagnostics classify. */
const attemptPromise = <A>(run: () => PromiseLike<A>) =>
  Effect.tryPromise({ try: run, catch: (error) => error });

/** Connectivity changes invalidate retained Claude processes without blocking session hooks. */
export function subscribeSwitches(options: {
  url: string;
  tokenPath: string;
  event: (value: unknown) => void;
  changed?: (connected: boolean) => void;
  retryMs?: number;
  context?: () => Plugin.Context | undefined;
  diagnostic?: (entry: Diagnostic) => void;
  /** How long the stream may stay down before it is a problem; the proxy can be starting. */
  graceMs?: number;
  /** Response headers must arrive within this; the attempt is cancelled and retried otherwise. */
  headerTimeoutMs?: number;
  /** A connected stream silent for this long, heartbeats included, is cancelled and retried. */
  idleTimeoutMs?: number;
}) {
  const headerMs = bounded(options.headerTimeoutMs, defaultEventsHeaderTimeoutMs);
  const idleMs = bounded(options.idleTimeoutMs, defaultEventsIdleTimeoutMs);
  const minimum = options.retryMs ?? 250;
  let token: string | undefined;
  let connected = false;
  const health = problemTransition(() => options.context?.(), {
    code: "cc-proxy.events",
    message: "cc-proxy client event stream unavailable",
    diagnostic: options.diagnostic,
    graceMs: options.graceMs,
  });
  function connection(next: boolean) {
    if (connected === next) return;
    connected = next;
    options.changed?.(next);
  }
  // A callback that has started runs to its end even if the subscription closes meanwhile, so
  // closing joins it. A failure that only the close caused is not one.
  const callback = <A>(run: () => Promise<A>) =>
    scopedPromise(async (signal) => {
      try {
        return await run();
      } catch (error) {
        if (signal.aborted) throw signal.reason;
        throw error;
      }
    });
  /** One connection: its request, deadlines and body belong to this scope and end with it. */
  const connect = (attempt: Attempt) =>
    Effect.gen(function* () {
      assertIsolatedRoot(options.tokenPath);
      assertIsolatedUrl(options.url);
      if (!token) token = (yield* attemptPromise(() => readFile(options.tokenPath, "utf8"))).trim();
      if (!token) {
        attempt.reason = "no_token";
        return yield* Effect.fail(new Error("Missing cc-proxy API token"));
      }
      attempt.stage = "request";
      // Aborting it, at the end of the attempt, cancels a request or body still open.
      const request = yield* Effect.acquireRelease(
        Effect.sync(() => new AbortController()),
        (controller) => Effect.sync(() => controller.abort()),
      );
      const response = yield* scopedPromise((signal) =>
        fetch(`${options.url.replace(/\/$/, "")}/cc/v1/events`, {
          headers: { authorization: `Bearer ${token}`, accept: "text/event-stream" },
          signal: AbortSignal.any([signal, request.signal]),
        }),
      ).pipe(Effect.timeout(headerMs));
      if (response.status === 401) token = undefined;
      const body = response.body;
      if (!response.ok || !body) {
        attempt.reason = "no_body";
        if (!response.ok)
          attempt.reason =
            response.status === 401 || response.status === 403 ? "http_auth" : "http_unavailable";
        yield* attemptPromise(async () => {
          await body?.cancel();
        });
        return yield* Effect.fail(new Error("cc-proxy events unavailable"));
      }
      connection(true);
      attempt.stage = "events";
      const reader = yield* Effect.acquireRelease(
        Effect.sync(() => body.getReader()),
        cancelReader,
      );
      // A frame the stream cannot bound ends it with a fixed reason.
      const frames = sseReader(MAX_FRAME_CHARS, () => new EventsError("event_too_large"));
      for (;;) {
        // Only the wait on the proxy is bounded; a slow consumer callback is not stream silence.
        const chunk = yield* attemptPromise(() => reader.read()).pipe(Effect.timeout(idleMs));
        if (chunk.done) break;
        for (const data of frames.push(chunk.value)) {
          if (!data) {
            yield* callback(() => health.recovered());
            continue;
          }
          const parsed = parseEvent(data);
          if (!parsed) {
            yield* callback(() => health.failed("events", undefined, "invalid_event"));
            continue;
          }
          yield* callback(async () => {
            await health.recovered();
            options.event(parsed.value);
          });
          attempt.delivered = true;
        }
      }
      yield* callback(() => health.failed("events", undefined, "stream_ended"));
    });
  /** Runs one connection to its end and records why it ended. Never fails: the loop outlives it. */
  const attempt = Effect.suspend(() => {
    const state: Attempt = { stage: "token_read", delivered: false };
    return Effect.scoped(connect(state)).pipe(
      Effect.catchCause((cause) => {
        if (Cause.hasInterruptsOnly(cause)) return Effect.failCause(cause);
        const error = Cause.squash(cause);
        return callback(() =>
          health.failed(
            state.stage,
            error,
            error instanceof EventsError ? error.reason : state.reason,
          ),
        );
      }),
      Effect.andThen(
        Effect.sync(() => {
          connection(false);
          return state.delivered;
        }),
      ),
    );
  });
  /** The wait before the next connection doubles up to the cap and starts over after an event. */
  const reconnect = Schedule.fromStep(
    Effect.sync(() => {
      let delay = minimum;
      return (_now: number, delivered: boolean) => {
        if (delivered) delay = minimum;
        const wait = delay;
        delay = Math.min(delay * 2, MAX_RECONNECT_MS);
        return Effect.succeed([wait, Duration.millis(wait)] as [number, Duration.Duration]);
      };
    }),
  );
  // Closing is the only way out: it interrupts the wait or the attempt and joins what is running.
  const owner = createCleanup();
  owner.fork(unrefTimers(attempt.pipe(Effect.repeat(reconnect))));
  return { close: owner.close };
}

class EventsError extends Error {
  constructor(readonly reason: FixedReason) {
    super("cc-proxy event framing failed");
  }
}

function parseEvent(data: string): { value: unknown } | undefined {
  try {
    return { value: JSON.parse(data) };
  } catch {
    return undefined;
  }
}
