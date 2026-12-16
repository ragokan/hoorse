import { Delay } from "#aot/src/accounts/claude/claude.schema.js";
import { parsePoolRefusal } from "./pool-refusal";

export const POOL_RESUME_MAX_ATTEMPTS = 3;
export const POOL_RESUME_BUFFER_MS = 60_000;
export const POOL_RESUME_JITTER_MS = 30_000;

/** Positive pool-policy evidence only; an ordinary 429/exit 75 must never schedule work. */
export function poolRetryDelay(error: unknown): number | null {
  const refusal = parsePoolRefusal(error);
  if (!refusal) return null;
  if (refusal.retryAfterMs !== null) return refusal.retryAfterMs;
  if (refusal.resetAt === undefined) return null;
  const ms = Math.max(0, refusal.resetAt - Date.now());
  return Delay.allows(ms) ? ms : null;
}

export function poolResumeAt(sessionID: string, recordedAt: number, retryAfterMs: number) {
  const jitter =
    new Bun.CryptoHasher("sha256").update(sessionID).digest().readUInt32BE(0) %
    (POOL_RESUME_JITTER_MS + 1);
  const at = recordedAt + retryAfterMs + POOL_RESUME_BUFFER_MS + jitter;
  return Delay.allows(at) && at <= 8_640_000_000_000_000 ? at : null;
}
