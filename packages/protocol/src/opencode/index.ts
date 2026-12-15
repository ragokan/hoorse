import "@hoorse/protocol/arktype.config";
import { type } from "arktype";

// Native OpenCode calls and events tunnelled over the Hoorse WebSocket.
// The app builds a call from the Request its `@opencode/client` fetch adapter receives,
// so `query` is the URL's search params as sent: deep-object keys such as
// `location[directory]` stay flat, and repeated keys become arrays.
export const OpenCodeSessionIdSchema = type("1 <= string <= 256");
export const OpenCodeFolderSchema = type("1 <= string <= 8192");

export const OPENCODE_CALL_METHODS = ["GET", "POST", "PUT", "PATCH", "DELETE"] as const;
// The request headers a call carries: the keys of `headers` below.
export const OPENCODE_FORWARDED_HEADERS = [
  "range",
  "if-range",
  "if-none-match",
  "if-modified-since",
  "x-opencode-capabilities",
] as const;
export const OpenCodeCallRequestSchema = type({
  type: "'opencode.call.request'",
  requestId: "1 <= string <= 256",
  method: type.enumerated(...OPENCODE_CALL_METHODS),
  // "/api/…" only: no origin, query string or fragment.
  path: "1 <= string <= 8192",
  "query?": { "[string]": "string | string[]" },
  // JSON only. Byte request bodies are not accepted.
  "body?": "unknown",
  // A usage read's Refresh: the daemon calls OpenCode if its stored answer is over a minute old.
  "refresh?": "boolean",
  // Byte and cache validators, and OpenCode's response-shape capabilities. Others are dropped.
  "headers?": {
    "range?": "string <= 256",
    "if-range?": "string <= 256",
    "if-none-match?": "string <= 256",
    "if-modified-since?": "string <= 256",
    // e.g. `experimental-media-uri`: messages reference media by URI instead of inline bytes.
    "x-opencode-capabilities?": "string <= 256",
  },
});
export type OpenCodeCallRequest = typeof OpenCodeCallRequestSchema.infer;
OPENCODE_FORWARDED_HEADERS satisfies readonly (keyof NonNullable<OpenCodeCallRequest["headers"]>)[];

// `code` stays a string on the wire so a later release can add codes additively.
export const OPENCODE_ERROR_CODES = [
  "bad_request",
  "not_allowed",
  "permission_denied",
  "opencode_unavailable",
  // A user stopped OpenCode on purpose; this is not an outage.
  "opencode_stopped",
  "location_not_ready",
  "invalid_diff",
  "session_folder_unknown",
  "delete_unconfirmed",
  "version_mismatch",
  "too_large",
  "timeout",
  "cancelled",
  // Input to an archived session: OpenCode 2.4.4 would run it without restoring the session.
  "session_archived",
] as const;
export type OpenCodeErrorCode = (typeof OPENCODE_ERROR_CODES)[number];
export const OPENCODE_FOLDER_MISSING_MESSAGE = "Folder does not exist";

/** These reads handle a missing Location without asking the user to fix an RPC failure. */
export function handlesMissingOpenCodeFolder(operation: string): boolean {
  return (
    operation === "location.get" ||
    operation === "rpc.catalog.agent.list" ||
    operation === "rpc.catalog.model.list" ||
    operation === "rpc.catalog.provider.list"
  );
}

export function isOpenCodeFolderMissing(error: { code: string; message: string }): boolean {
  return (
    error.code === "folder_missing" ||
    (error.code === "bad_request" && error.message === OPENCODE_FOLDER_MISSING_MESSAGE)
  );
}

/** Native VCS can require a review base before it can answer; the client can choose a default. */
export function isOpenCodeVcsReviewBaseRequired(error: unknown): boolean {
  return (
    typeof error === "object" &&
    error !== null &&
    "_tag" in error &&
    error._tag === "ServiceUnavailableError" &&
    "service" in error &&
    error.service === "vcs" &&
    "message" in error &&
    error.message === "Choose a review base"
  );
}

// Native Automation.DisabledError: aggregate readers discover per-folder support by listing.
export const OPENCODE_AUTOMATIONS_DISABLED_MESSAGE =
  "Automations are disabled. Set automations to true in config to enable them.";
export function isOpenCodeAutomationsDisabled(error: unknown): boolean {
  if (typeof error !== "object" || error === null || !("_tag" in error) || !("message" in error))
    return false;
  return (
    error._tag === "ForbiddenError" &&
    (error.message === OPENCODE_AUTOMATIONS_DISABLED_MESSAGE ||
      error.message === "Automations are disabled; set experimental.automations in config")
  );
}
export const OpenCodeErrorSchema = type({ code: "string", message: "string" });

// Native JSON passes through unchanged. Bytes (files, media, non-JSON bodies) are base64.
export const OpenCodeBodySchema = type.or(
  { encoding: "'json'", data: "unknown" },
  { encoding: "'base64'", data: "string" },
  { encoding: "'empty'" },
);
export type OpenCodeBody = typeof OpenCodeBodySchema.infer;

// A native HTTP error keeps its status and body with `error: null`.
// `status` is 0 when the daemon answered without a native response.
export const OpenCodeCallResponseSchema = type({
  type: "'opencode.call.response'",
  payload: {
    requestId: "string",
    status: "number.integer & number.safe",
    headers: { "[string]": "string" },
    body: OpenCodeBodySchema,
    error: OpenCodeErrorSchema.or("null"),
  },
});
export type OpenCodeCallResponse = typeof OpenCodeCallResponseSchema.infer;

export function isOpenCodeVcsReviewBaseRefusal({
  status,
  body,
  error,
}: OpenCodeCallResponse["payload"]): boolean {
  return (
    status === 503 &&
    error === null &&
    body.encoding === "json" &&
    isOpenCodeVcsReviewBaseRequired(body.data)
  );
}

// Aborts an in-flight call from the same connection. The target call still gets its
// response, with error `cancelled`.
export const OpenCodeCallCancelRequestSchema = type({
  type: "'opencode.call.cancel.request'",
  requestId: "1 <= string <= 256",
  target: "1 <= string <= 256",
});
export const OpenCodeCallCancelResponseSchema = type({
  type: "'opencode.call.cancel.response'",
  payload: { requestId: "string", target: "string", cancelled: "boolean" },
});
export type OpenCodeCallCancelResponse = typeof OpenCodeCallCancelResponseSchema.infer;

// What the daemon accepts in one subscription (CONTRACTS §2.2); the wire allows more.
export const OPENCODE_DEMAND_LIMITS = { folders: 8, sessions: 32 } as const;

// A position in the daemon's shared OpenCode event stream: small enough to store with a cache.
// `epoch` names one connection of one daemon run to OpenCode's `/api/event`, which has no
// resume cursor of its own; `lastEventId` counts that connection's events from 1. A cursor of
// another epoch never resumes.
export const OpenCodeReplayCursorSchema = type({
  epoch: "1 <= string <= 256",
  lastEventId: "number.integer >= 0 & number.safe",
});
export type OpenCodeReplayCursor = typeof OpenCodeReplayCursorSchema.infer;

// Where the shared stream stands when a subscription starts or a gap begins. A repair can
// re-read only what changed since its cache: `startedAt` is when this epoch's OpenCode stream
// connected, `serverTime` the daemon's clock now (both ms since the Unix epoch). `cursor` and
// `startedAt` are null while OpenCode is unreachable.
export const OpenCodeStreamPositionSchema = type({
  cursor: OpenCodeReplayCursorSchema.or("null"),
  startedAt: "number | null",
  serverTime: "number",
});
export type OpenCodeStreamPosition = typeof OpenCodeStreamPositionSchema.infer;

// One subscription per connection. A new request replaces its demand atomically; an
// empty demand, `subscription.release.request` or closing the socket ends it.
// Tiers: `discovery` is host-wide light discovery, `folders` the selected folders'
// catalogs and global forms, `sessions` the viewed sessions' content.
const OpenCodeFoldersSchema = OpenCodeFolderSchema.array().atMostLength(256);
const OpenCodeSessionIdsSchema = OpenCodeSessionIdSchema.array().atMostLength(256);
export const OpenCodeEventsSubscribeRequestSchema = type({
  type: "'opencode.events.subscribe.request'",
  requestId: "1 <= string <= 256",
  discovery: "boolean",
  folders: OpenCodeFoldersSchema,
  sessions: OpenCodeSessionIdsSchema,
  // The cursor of the last message received under this same demand, or a narrower one. When the
  // daemon still retains every event after it, those events follow the response, filtered by
  // this demand, and the response says `replayed: true`.
  "resume?": OpenCodeReplayCursorSchema,
  // With `resume`: the demand the replay is filtered by, in place of the request's own. A widened
  // demand names the part the cursor was earned under, so the sessions and folders it adds start
  // at the response and get no half of a history; the response's demand then goes live. It must be
  // within the request's demand.
  "replayDemand?": {
    discovery: "boolean",
    folders: OpenCodeFoldersSchema,
    sessions: OpenCodeSessionIdsSchema,
  },
});
export type OpenCodeEventsSubscribeRequest = typeof OpenCodeEventsSubscribeRequestSchema.infer;

// Events of `epoch` follow this response. Take snapshots after it and after every gap, unless
// `replayed` is true: then the events after the request's `resume` cursor follow, and a replica
// that had everything up to that cursor stays current without snapshots. `replayed: false`
// answers a `resume` the daemon can't cover: an older epoch, a cursor past its retained
// suffix, or OpenCode unreachable.
export const OpenCodeEventsSubscribeResponseSchema = type({
  type: "'opencode.events.subscribe.response'",
  payload: {
    requestId: "string",
    subscriptionId: "string | null",
    epoch: "string | null",
    error: OpenCodeErrorSchema.or("null"),
    "replayed?": "boolean",
    // With `replayed: true`: how many events follow as the replay. None means the stream is
    // current at `stream.cursor` as it stands, with no event to wait for.
    "replayedEvents?": "number.integer >= 0 & number.safe",
    "stream?": OpenCodeStreamPositionSchema,
  },
});
export type OpenCodeEventsSubscribeResponse = typeof OpenCodeEventsSubscribeResponseSchema.infer;

export const OpenCodeNativeEventSchema = type({
  "[string]": "unknown",
  type: "string",
  data: "unknown",
});
export type OpenCodeNativeEvent = typeof OpenCodeNativeEventSchema.infer;

// Native events remain unchanged and in upstream order. The daemon also inserts safe
// `hoorse.background-shells.changed` invalidations (empty data) after shell witnesses and native
// job updates that change the running job list.
// `cursor` confirms delivery of every event this demand selects up to that stream position.
// Resume from the last cursor received.
export const OpenCodeEventMessageSchema = type({
  type: "'opencode.event'",
  payload: {
    subscriptionId: "string",
    epoch: "string",
    events: OpenCodeNativeEventSchema.array(),
    "cursor?": OpenCodeReplayCursorSchema,
  },
});
export type OpenCodeEventMessage = typeof OpenCodeEventMessageSchema.infer;

// OpenCode's event stream has no replay. A gap starts a new epoch: drop events of older
// epochs, buffer new ones, re-read snapshots and then apply the buffer.
// `upstream_down`: OpenCode is unreachable and state is unknown, never finished; wait for
// the next gap. `upstream_reconnect`: the stream is back, possibly from a replaced
// service. `overflow`: this subscription fell behind and its queue was dropped.
// `permissions_changed`: the old demand was revoked; establish a new subscription.
export const OPENCODE_GAP_REASONS = [
  "upstream_down",
  "upstream_reconnect",
  "overflow",
  "permissions_changed",
] as const;
export type OpenCodeGapReason = (typeof OPENCODE_GAP_REASONS)[number];
export const OpenCodeEventsGapSchema = type({
  type: "'opencode.events.gap'",
  payload: {
    subscriptionId: "string",
    epoch: "string",
    reason: "string",
    "stream?": OpenCodeStreamPositionSchema,
  },
});
export type OpenCodeEventsGap = typeof OpenCodeEventsGapSchema.infer;

export const OpenCodeInboundSchemas = [
  OpenCodeCallRequestSchema,
  OpenCodeCallCancelRequestSchema,
  OpenCodeEventsSubscribeRequestSchema,
] as const;
export const OpenCodeOutboundSchemas = [
  OpenCodeCallResponseSchema,
  OpenCodeCallCancelResponseSchema,
  OpenCodeEventsSubscribeResponseSchema,
  OpenCodeEventMessageSchema,
  OpenCodeEventsGapSchema,
] as const;
export type OpenCodeInbound = (typeof OpenCodeInboundSchemas)[number]["infer"];
export type OpenCodeOutbound = (typeof OpenCodeOutboundSchemas)[number]["infer"];
