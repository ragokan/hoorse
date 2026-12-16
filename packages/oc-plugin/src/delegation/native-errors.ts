import { isRecord } from "./values.js";

/**
 * OpenCode's typed native errors carry their class in `_tag`; a message never identifies one. This
 * is the one reading of that tag, so the same error is never answered differently in two modules.
 */
export function isNativeError(error: unknown, ...tags: readonly string[]) {
  return isRecord(error) && typeof error._tag === "string" && tags.includes(error._tag);
}

/** The session does not exist (any longer): deleted, or never created. */
export function isSessionNotFound(error: unknown) {
  return isNativeError(error, "SessionNotFoundError");
}

/**
 * The plugin Context (`ctx.session.get` and its siblings) raises the in-process service's errors
 * under a dotted tag: `Session.NotFoundError` where the HTTP client raises `SessionNotFoundError`.
 * A read through the Context must test this tag; `isSessionNotFound` never matches it.
 */
export function isContextSessionNotFound(error: unknown) {
  return isNativeError(error, "Session.NotFoundError");
}

/** `.catch(missingSession)`: a missing session reads as `undefined`, every other failure rethrows. */
export function missingSession(error: unknown): undefined {
  if (isSessionNotFound(error)) return undefined;
  throw error;
}

/** The directory a native `LocationNotFoundError` names; absent when the error carries none. */
function namedDirectory(error: unknown) {
  const location = isRecord(error) ? error.location : undefined;
  return isRecord(location) && typeof location.directory === "string" && location.directory !== ""
    ? location.directory
    : undefined;
}

/**
 * Whether `error` is native's answer that the Location `observed` is gone. `observed` is the
 * directory of the session's own Location in the snapshot the read belongs to; the error must name
 * exactly that directory. Native boots a session's own Location for its pending reads, so a match
 * means this session's folder is verifiably gone. Any other Location error (a session that moved
 * between snapshot and read, another Location, or an error that names none) says nothing verified
 * about this member, so it is not an answer here.
 */
export function locationGone(error: unknown, observed: string | undefined) {
  return (
    isNativeError(error, "LocationNotFoundError") &&
    observed !== undefined &&
    namedDirectory(error) === observed
  );
}

/**
 * `.catch(missingLocation(observed))`: a session whose own Location (its folder, e.g. a removed
 * worktree) is gone reads as `undefined`. Every other failure rethrows, including a Location error
 * that cannot be tied to `observed`: it is not certified as this member's, and failing loudly keeps
 * it visible without ever certifying a settlement. Native raises it for the session-scoped pending
 * reads (`permission.list`, `session.form.list`). `undefined` means unreadable, not empty: callers
 * must not take it for "nothing pending". Catch each read alone: `joined` wraps two failures into
 * an `AggregateError` that carries no tag.
 */
export function missingLocation(observed: string | undefined) {
  return (error: unknown): undefined => {
    if (locationGone(error, observed)) return undefined;
    throw error;
  };
}

/**
 * The field a status result carries when the session's pending input (inbox, forms, permission
 * requests) could not be read because its own Location is gone. Its lists are then placeholders,
 * never an answer. Status/wait stay unknown; a notification-only idle retirement certifies work,
 * not these placeholder lists.
 */
export const locationMissingInput = { inputUnavailable: "location_missing" } as const;
