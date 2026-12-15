import { ArkErrors } from "arktype/runtime";
import {
  Delay,
  FailureResponse,
  ProviderFailure,
  RateLimitBody,
} from "#aot/src/accounts/claude/claude.schema.js";

// A remote pool client gets the reset time on the pool host's clock instead of a countdown.
const proxy =
  /^cc-proxy: (?:all accounts are spent|no eligible accounts under the configured pool limits)(?:; retry in ([0-9]+) seconds| until ([0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}(?:\.[0-9]+)?Z))?$/u;
const launch =
  /^Claude Code process exited with code 75\. stderr: All accounts are spent(?:; retry in ([0-9]+) seconds)?(?:\r?\ncat: write error: Broken pipe)?(?:\r?\n)?$/u;
const api = /^API Error: ?([0-9]{3}) ([\s\S]+)$/u;

/**
 * cc-proxy's refusal behind a provider failure, or null for any other failure (an ordinary 429
 * or exit 75 included): the countdown (the error's own retryAfterMs first, then the refusal's
 * seconds), or the reset a remote pool host names instead, on its own clock. No node:* imports:
 * Hoorse parses the same failures.
 */
export function parsePoolRefusal(
  error: unknown,
): { retryAfterMs: number | null; resetAt?: number } | null {
  if (!ProviderFailure.allows(error)) return null;
  const wrapped = api.exec(error.message);
  if (wrapped && wrapped[1] !== "429") return null;
  const response = (body: unknown) => {
    if (typeof body !== "string") return null;
    try {
      const decoded = RateLimitBody(JSON.parse(body));
      if (decoded instanceof ArkErrors) return null;
      return proxy.exec(decoded.error.message);
    } catch {
      return null;
    }
  };
  const match =
    response(FailureResponse.allows(error.response) ? error.response.body : undefined) ??
    response(wrapped?.[2]) ??
    proxy.exec(error.message) ??
    (error.type === "provider.unknown" ? launch.exec(error.message) : null);
  if (!match) return null;
  let retryAfterMs = match[1] === undefined ? null : Number(match[1]) * 1000;
  if (Delay.allows(error.retryAfterMs)) retryAfterMs = error.retryAfterMs;
  else if (!Delay.allows(retryAfterMs)) retryAfterMs = null;
  const resetAt = match[2] === undefined ? undefined : Date.parse(match[2]);
  return Delay.allows(resetAt) ? { retryAfterMs, resetAt } : { retryAfterMs };
}
