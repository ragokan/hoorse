// Checklist ticks: trustme.genui.tick.request { sessionId, partId, key, checked } stores the tick
// in the message's trustme annotation (metadata.trustme.ticks[partId][key]) and emits
// trustme.genui.ticked so every viewer follows. The Trustme daemon owns the OpenCode message read
// and metadata write; this module is the pure policy and persistence step it calls.
import {
  withGenuiTick,
  type GenuiTickedPayload,
  type GenuiTickInput,
} from "../../../packages/protocol/src/trustme/genui-core";

export interface GenuiMessagePart {
  id?: string;
  type?: string;
}

export interface GenuiMessage {
  id: string;
  metadata?: Record<string, unknown>;
  content?: readonly GenuiMessagePart[];
}

export interface GenuiDaemonDeps {
  /** The session's messages (as OpenCode session.context returns them), oldest or newest first. */
  messages(sessionId: string, signal?: AbortSignal): Promise<readonly GenuiMessage[]>;
  /** Replaces one message's metadata (read-modify-write done by this module). */
  updateMessageMetadata(input: {
    sessionId: string;
    messageId: string;
    metadata: Record<string, unknown>;
    signal?: AbortSignal;
  }): Promise<void>;
  /** Broadcasts the tick to every client (the daemon's tunnel/events path). */
  emitTicked(event: GenuiTickedPayload): void | Promise<void>;
}

export type GenuiTickErrorCode = "bad_request" | "part_not_found" | "message_unavailable";

export type GenuiTickOutcome =
  | { ok: true; event: GenuiTickedPayload }
  | { ok: false; code: GenuiTickErrorCode; message: string };

export const GENUI_TICK_ERRORS = {
  bad_request: "Invalid checklist tick.",
  part_not_found: "That checklist is no longer in the conversation.",
  message_unavailable: "The checklist could not be saved.",
} as const;

/** Validates a tick request payload; a valid input or the refusal code. */
export function parseGenuiTickInput(input: unknown): GenuiTickInput | GenuiTickErrorCode {
  if (typeof input !== "object" || input === null || Array.isArray(input)) return "bad_request";
  const value = input as Record<string, unknown>;
  const { sessionId, partId, key, checked } = value;
  if (typeof sessionId !== "string" || sessionId.length < 1 || sessionId.length > 256)
    return "bad_request";
  if (typeof partId !== "string" || partId.length < 1 || partId.length > 256) return "bad_request";
  if (typeof key !== "string" || key.length < 1 || key.length > 512) return "bad_request";
  if (typeof checked !== "boolean") return "bad_request";
  return { sessionId, partId, key, checked };
}

export function isGenuiTickInput(
  value: GenuiTickInput | GenuiTickErrorCode,
): value is GenuiTickInput {
  return typeof value === "object";
}

/** Finds the message holding the tool part and writes the tick into its annotation. */
export async function persistGenuiTick(
  deps: GenuiDaemonDeps,
  input: unknown,
  signal?: AbortSignal,
): Promise<GenuiTickOutcome> {
  const parsed = parseGenuiTickInput(input);
  if (!isGenuiTickInput(parsed))
    return { ok: false, code: parsed, message: GENUI_TICK_ERRORS[parsed] };
  let messages: readonly GenuiMessage[];
  try {
    messages = await deps.messages(parsed.sessionId, signal);
  } catch {
    return {
      ok: false,
      code: "message_unavailable",
      message: GENUI_TICK_ERRORS.message_unavailable,
    };
  }
  const message = messages.find(
    (candidate) =>
      Array.isArray(candidate.content) &&
      candidate.content.some((part) => part.type === "tool" && part.id === parsed.partId),
  );
  if (!message)
    return { ok: false, code: "part_not_found", message: GENUI_TICK_ERRORS.part_not_found };
  const metadata = withGenuiTick(message.metadata, parsed.partId, parsed.key, parsed.checked);
  try {
    await deps.updateMessageMetadata({
      sessionId: parsed.sessionId,
      messageId: message.id,
      metadata,
      signal,
    });
  } catch {
    return {
      ok: false,
      code: "message_unavailable",
      message: GENUI_TICK_ERRORS.message_unavailable,
    };
  }
  const event: GenuiTickedPayload = {
    sessionId: parsed.sessionId,
    partId: parsed.partId,
    key: parsed.key,
    checked: parsed.checked,
  };
  try {
    await deps.emitTicked(event);
  } catch {
    // The tick is stored; a failed broadcast is recovered by the next message read.
  }
  return { ok: true, event };
}

/** The correlated response message for a successful tick. */
export function genuiTickResponse(requestId: string) {
  return { type: "trustme.genui.tick.response" as const, payload: { requestId } };
}

/** The broadcast message for a tick. */
export function genuiTickedMessage(event: GenuiTickedPayload) {
  return { type: "trustme.genui.ticked" as const, payload: event };
}
