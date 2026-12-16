import "../../../arktype.config.ts";
import { type } from "arktype";

/** A cc-proxy event that moved a session to another account. */
export const SwitchEvent = type({ type: "'session.switch'", sessionKey: "string" });

/**
 * A provider failure that may be the pool's own limit: an ordinary 429 never schedules work. Its
 * type is compared as text. Read through `.allows()`, so the narrowed object declares its own
 * `"+"` (README, Validation).
 */
export const ProviderFailure = type("object")
  .narrow((o) => !Array.isArray(o))
  .and({
    "+": "ignore",
    type: "unknown",
    message: "string",
    "status?": "429",
    "response?": "unknown",
    "retryAfterMs?": "unknown",
  })
  .narrow((e) =>
    ["provider.unknown", "provider.rate-limit", "provider.quota"].includes(String(e.type)),
  );

/** The provider response the failure carries. */
export const FailureResponse = type("object")
  .narrow((o) => !Array.isArray(o))
  .and({ "body?": "unknown" });

/** Anthropic's error body; cc-proxy's refusal is its message. */
export const RateLimitBody = type("object")
  .narrow((o) => !Array.isArray(o))
  .and({
    "type?": "'error'",
    error: type("object")
      .narrow((o) => !Array.isArray(o))
      .and({ "type?": "'rate_limit_error'", message: "string" }),
  });

/** A wait in milliseconds: a non-negative safe integer. */
export const Delay = type("0 <= number.integer <= 9007199254740991");

/** The pool recovery pointer; other fields pass through as stored. */
export const PoolPointer = type({
  "+": "ignore",
  scheduleID: type("string").narrow((s) => s === "" || s.startsWith("aut_")),
  inputID: "string",
  busyAt: "number",
});

/** The recovery chain; other fields pass through as stored. */
export const PoolChain = type({
  "+": "ignore",
  generation: "string",
  attempts: "0 <= number.integer <= 9007199254740991",
});
