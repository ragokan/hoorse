import "../../arktype.config.ts";
import { type } from "arktype";

const Entry = type("object").narrow((o) => !Array.isArray(o));

export const MAX_ID = 128;
/** A form field's key and type, and an option's value, are reply identities: never shortened. */
const MAX_FIELD_TYPE = 32;
const MAX_OPTION_VALUE = 256;

/** A host, session, request or form ID on the attention wire. */
export const AttentionId = type(`0 < string <= ${MAX_ID}`);
const Id = AttentionId;

/** A delegation edge. A row without a boolean `permanent` is refused and skipped by every read. */
export const StoredEdge = Entry.and({
  version: "1",
  kind: "'native'",
  parentSessionID: "string",
  messageID: "string",
  callID: "string",
  sessionID: "string",
  operationID: "string",
  inputDigest: "string",
  inputID: "string",
  logicalDepth: "number",
  group: "string | null",
  createdAt: "number",
  permanent: "boolean",
}).pipe((e) => ({
  version: 1 as const,
  parentSessionID: e.parentSessionID,
  messageID: e.messageID,
  callID: e.callID,
  sessionID: e.sessionID,
  operationID: e.operationID,
  inputDigest: e.inputDigest,
  inputID: e.inputID,
  logicalDepth: e.logicalDepth,
  permanent: e.permanent,
  group: e.group,
  kind: "native" as const,
  createdAt: e.createdAt,
}));

/**
 * A stored input-overflow episode. The reader still checks it against the key it was read from,
 * and that `episode` is a safe integer of at least 1.
 */
export const StoredOverflow = Entry.and({
  parentSessionID: "string",
  destinationHostID: "string",
  sessionID: "string",
  episode: "number",
  noticeID: "string",
  status: "'pending' | 'admitted' | 'resolved' | 'cancelled'",
  resume: "boolean",
  "blocked?": Entry.and({
    kind: "'question' | 'permission'",
    hostID: Id,
    sessionID: Id,
    requestID: Id,
  }),
});

/** The automatic-archive sweep's retry row. The reader still checks its counts and `after`. */
export const StoredSweepRetry = Entry.and({
  attempts: "number",
  failures: "number",
  after: "number",
  stage: "'service' | 'catalog' | 'active'",
  reason: "string",
  // Rows from older plugins already reported the first failure and omit this marker.
  "problemDeferred?": "true",
});

/** One delegation's cleanup retry row. The reader still checks `attempts` and `after`. */
export const StoredCleanupRetry = Entry.and({
  operationID: "string",
  attempts: "number",
  after: "number",
});

/** A pending form or permission; its display fields are read and bounded separately. */
export const PendingNotice = type({
  "+": "ignore",
  kind: "'permission' | 'question'",
  hostID: Id,
  sessionID: Id,
  requestID: Id,
  title: "string",
  "action?": "string",
});

/** A form field whose key and type fit unshortened. */
export const NoticeField = type({
  "+": "ignore",
  key: `string <= ${MAX_ID}`,
  type: `string <= ${MAX_FIELD_TYPE}`,
});

/** A form option whose value fits unshortened. */
export const NoticeOption = type({
  "+": "ignore",
  value: `string <= ${MAX_OPTION_VALUE}`,
  label: "string",
});

/** A session the observation proved complete. */
export const AttentionOwner = type({ "+": "ignore", hostID: Id, sessionID: Id });

/** A question receipt's identity; extra receipt fields are allowed. */
export const QuestionIdentity = type({
  formID: Id,
  requestHostID: Id,
  requestSessionID: Id,
}).pipe((q) => ({
  formID: q.formID,
  requestHostID: q.requestHostID,
  requestSessionID: q.requestSessionID,
}));

/**
 * A stored question route; a remote route (nonempty) is no longer followed. Read through
 * `.allows()`, so the narrowed object declares its own `"+"` (README, Validation).
 */
export const QuestionTarget = type({
  "+": "ignore",
  formID: `string <= ${MAX_ID}`,
  hostID: `string <= ${MAX_ID}`,
  sessionID: `string <= ${MAX_ID}`,
  "route?": "unknown",
}).narrow((t) => !(Array.isArray(t.route) && t.route.length !== 0));

/** A root's observation watermark. */
export const Generation = type("number");

/** A question answer: each field a string, boolean, number or list of strings. */
export const FormAnswer = type({ "[string]": "string | boolean | number | string[]" });
