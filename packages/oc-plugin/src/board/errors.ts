import type { GhFailure } from "../work/gh";
import type { GraphError } from "./gql";
import { errorText } from "./gql";

/** The `board.policy` codes: the work area's, plus the Board's own. */
export type BoardPolicyCode =
  | "cancelled"
  | "session_not_found"
  | "service_unavailable"
  | "service_owner_mismatch"
  | "work_limit"
  | "work_invalid"
  | "stale_rev"
  | "invalid_input"
  | "scope"
  | "forbidden"
  | "not_found"
  | "failed";

/** A refusal: an answer the app shows by its code, not a failure of the call. */
export class BoardPolicyError extends Error {
  constructor(
    readonly code: BoardPolicyCode,
    message: string = code,
  ) {
    super(message);
    this.name = "BoardPolicyError";
  }
}

const SCOPE = /scopes?\b|insufficient/i;
const FORBIDDEN = /forbidden|HTTP 403|not accessible|permission|must have (?:push|write|admin)/i;
const NOT_FOUND = /not found|could not resolve|HTTP 404/i;

function byText(message: string): BoardPolicyError {
  if (SCOPE.test(message)) return new BoardPolicyError("scope", message);
  if (FORBIDDEN.test(message)) return new BoardPolicyError("forbidden", message);
  if (NOT_FOUND.test(message)) return new BoardPolicyError("not_found", message);
  return new BoardPolicyError("failed", message || "GitHub refused the change");
}

/** What a failed write was refused for: GitHub's error types first, then what gh printed. */
export function writeRefusal(
  failure: GhFailure | { errors: readonly GraphError[] },
): BoardPolicyError {
  if ("errors" in failure) {
    const types = new Set(failure.errors.map((error) => error.type));
    const message = errorText(failure.errors);
    if (types.has("INSUFFICIENT_SCOPES")) return new BoardPolicyError("scope", message);
    if (types.has("FORBIDDEN")) return new BoardPolicyError("forbidden", message);
    if (types.has("NOT_FOUND")) return new BoardPolicyError("not_found", message);
    return byText(message);
  }
  if (failure.reason === "missing" || failure.reason === "signed-out")
    return new BoardPolicyError("failed", failure.message);
  return byText(failure.message);
}
