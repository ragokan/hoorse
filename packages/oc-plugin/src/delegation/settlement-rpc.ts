import type { Context } from "@opencode/plugin/promise/plugin";
import { isRecord } from "../shared/record.js";
import { ownService } from "./service.js";
import { activeWork } from "./active-work.js";
import { commandsLeft, observeDescendants, settlement } from "./settlement.js";
import { isSessionNotFound } from "./native-errors.js";
import { NativeTransportError } from "../runtime/own-service.js";
import { settlementBudget } from "./settlement-diagnostics.js";
import { SessionSettlementOutput } from "#aot/src/delegation/settlement.schema.js";

interface SettlementAnswer {
  settlement: string;
  running: boolean;
  settled: boolean;
  reason?: "deadline" | "session_missing";
  commands?: number;
}

/** Classify only a wholly expected failure; a genuine sibling in a joined read still fails loudly. */
function expectedFailure(
  error: unknown,
  deadline: AbortSignal,
): "deadline" | "session_missing" | "native_unavailable" | undefined {
  if (error instanceof AggregateError) {
    const reasons = error.errors.map((failure: unknown) => expectedFailure(failure, deadline));
    if (reasons.length === 0 || reasons.some((reason) => reason === undefined)) return undefined;
    if (reasons.includes("deadline")) return "deadline";
    // A concurrent deletion must not clear a local transport incident.
    return reasons.includes("native_unavailable") ? "native_unavailable" : "session_missing";
  }
  if (deadline.aborted && error === deadline.reason) return "deadline";
  if (isSessionNotFound(error)) return "session_missing";
  if (error instanceof NativeTransportError) return "native_unavailable";
  return undefined;
}

/** UI consumers need proof, not message contents or archive inspection. */
export function createSettlementRpc(ctx: Context, timeoutMs = 4_000, now: () => number = Date.now) {
  return {
    methods: {
      "sessions.settlement": {
        input: {
          type: "object",
          additionalProperties: false,
          required: ["sessionID"],
          properties: { sessionID: { type: "string", minLength: 1, maxLength: 256 } },
        },
        output: SessionSettlementOutput,
      },
    } as const,
    handlers: {
      async "sessions.settlement"(
        input: unknown,
        call: { signal: AbortSignal },
      ): Promise<SettlementAnswer> {
        if (!isRecord(input) || typeof input.sessionID !== "string")
          throw new TypeError("Invalid sessions.settlement input");
        const { sessionID } = input;
        const began = !call.signal.aborted;
        // A local cap; Hoorse's shared five-second attempt can expire first during preflight.
        const deadline = AbortSignal.timeout(timeoutMs);
        const signal = AbortSignal.any([call.signal, deadline]);
        const left = Promise.withResolvers<never>();
        const leave = () => left.reject(signal.reason);
        signal.addEventListener("abort", leave, { once: true });
        try {
          signal.throwIfAborted();
          // Discovery shares a probe with other callers, so it cannot cancel that probe for us.
          const client = await Promise.race([ownService(signal), left.promise]);
          signal.throwIfAborted();
          const work = await activeWork(client, signal);
          const observation = await observeDescendants(ctx, client, sessionID, work, signal, true);
          const commands = observation.running
            ? await commandsLeft(ctx, client, sessionID, work, signal, now())
            : undefined;
          signal.throwIfAborted();
          const response: SettlementAnswer = {
            settlement,
            running: observation.running,
            settled: !observation.running && !observation.unknown,
            ...(commands === undefined ? {} : { commands }),
          };
          await settlementBudget(ctx, sessionID, undefined, now);
          return response;
        } catch (error) {
          if (began && call.signal.aborted)
            await settlementBudget(ctx, sessionID, "settlement_cancelled", now);
          call.signal.throwIfAborted();
          const reason = expectedFailure(error, deadline);
          if (reason === undefined) throw error;
          if (reason === "deadline")
            await settlementBudget(ctx, sessionID, "settlement_deadline", now);
          else if (reason === "native_unavailable")
            await settlementBudget(ctx, sessionID, "settlement_native_unavailable", now);
          else await settlementBudget(ctx, sessionID, undefined, now);
          return {
            settlement,
            running: false,
            settled: false,
            ...(reason === "native_unavailable" ? {} : { reason }),
          };
        } finally {
          signal.removeEventListener("abort", leave);
        }
      },
    },
  };
}
