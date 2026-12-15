import { expect, test } from "bun:test";
import { poolResumeAt, poolRetryDelay } from "./quota-delay";

const refusal = (message: string, extra = {}) => ({ type: "provider.unknown", message, ...extra });
test("only positive pool-policy evidence with a usable countdown can schedule", () => {
  for (const wording of [
    "all accounts are spent",
    "no eligible accounts under the configured pool limits",
  ]) {
    const message = `cc-proxy: ${wording}; retry in 3798 seconds`;
    const body = JSON.stringify({ type: "error", error: { type: "rate_limit_error", message } });
    expect(poolRetryDelay(refusal(message))).toBe(3_798_000);
    expect(poolRetryDelay(refusal(`API Error: 429 ${body}`))).toBe(3_798_000);
    expect(
      poolRetryDelay(refusal("Quota", { response: { body }, status: 429, retryAfterMs: 1234 })),
    ).toBe(1234);
  }
  expect(
    poolRetryDelay(
      refusal(
        "Claude Code process exited with code 75. stderr: All accounts are spent; retry in 90 seconds",
      ),
    ),
  ).toBe(90_000);
  expect(
    poolRetryDelay(
      refusal(
        "Claude Code process exited with code 75. stderr: All accounts are spent; retry in 0 seconds\ncat: write error: Broken pipe\n",
      ),
    ),
  ).toBe(0);
  for (const error of [
    null,
    {},
    refusal("Too many requests", { status: 429, retryAfterMs: 1 }),
    refusal("Claude Code process exited with code 75. stderr: Temporary failure"),
    refusal("cc-proxy: all accounts are spent"),
    refusal("cc-proxy: all accounts are spent; retry in -1 seconds"),
    refusal("cc-proxy: all accounts are spent; retry in 9999999999999999999999999 seconds"),
    refusal("cc-proxy: all accounts are spent; retry in 1 seconds", { status: 500 }),
    refusal("API Error: 500 cc-proxy: all accounts are spent; retry in 1 seconds"),
    refusal("unrelated cc-proxy: all accounts are spent; retry in 1 seconds"),
    { type: "aborted", message: "cc-proxy: all accounts are spent; retry in 1 seconds" },
  ])
    expect(poolRetryDelay(error)).toBeNull();
});

test("a quota-typed pool refusal schedules, a native plan limit does not", () => {
  // OpenCode 2.5.1 types a Claude subscription limit as provider.quota instead of
  // provider.unknown, with the wait in retryAfterMs. A cc-proxy refusal that Claude
  // marks rate_limit takes the same type; only its cc-proxy wording may schedule.
  const quota = (message: string, extra = {}) => ({ type: "provider.quota", message, ...extra });
  const message = "cc-proxy: all accounts are spent; retry in 90 seconds";
  const body = JSON.stringify({ type: "error", error: { type: "rate_limit_error", message } });
  expect(poolRetryDelay(quota(message))).toBe(90_000);
  expect(poolRetryDelay(quota(`API Error: 429 ${body}`))).toBe(90_000);
  expect(
    poolRetryDelay(
      quota("Claude Code subscription limit reached (five hour). Resets at 1/1/2027, 12:00 PM.", {
        retryAfterMs: 3_600_000,
      }),
    ),
  ).toBeNull();
});

test("a remote pool host's reset time counts from now", () => {
  // cc-proxy names the reset instead of a countdown for a remote pool client (proxy/attempt.ts).
  const until = (ms: number) =>
    `cc-proxy: all accounts are spent until ${new Date(Date.now() + ms).toISOString()}`;
  const body = JSON.stringify({
    type: "error",
    error: { type: "rate_limit_error", message: until(3_798_000) },
  });
  for (const error of [refusal(until(3_798_000)), refusal(`API Error: 429 ${body}`)]) {
    const delay = poolRetryDelay(error)!;
    expect(delay).toBeGreaterThan(3_797_000);
    expect(delay).toBeLessThanOrEqual(3_798_000);
  }
  expect(poolRetryDelay(refusal(until(-60_000)))).toBe(0);
  expect(poolRetryDelay(refusal(until(3_798_000), { retryAfterMs: 1234 }))).toBe(1234);
  for (const message of [
    "cc-proxy: all accounts are spent until tomorrow",
    "cc-proxy: all accounts are spent until 2026-13-45T99:00:00.000Z",
    `${until(1000)} and later`,
  ])
    expect(poolRetryDelay(refusal(message))).toBeNull();
});

test("deadline is reset plus fixed buffer and stable bounded per-session jitter, including long resets", () => {
  const now = 1_700_000_000_000;
  const reset = 90 * 60_000;
  const times = Array.from({ length: 100 }, (_, i) => poolResumeAt(`ses_${i}`, now, reset)!);
  for (const at of times) {
    expect(at).toBeGreaterThanOrEqual(now + reset + 60_000);
    expect(at).toBeLessThanOrEqual(now + reset + 90_000);
  }
  expect(new Set(times).size).toBeGreaterThan(90);
  expect(poolResumeAt("ses_1", now + 1, reset)).toBe(poolResumeAt("ses_1", now, reset)! + 1);
  expect(poolResumeAt("ses_1", Number.MAX_SAFE_INTEGER, reset)).toBeNull();
});
