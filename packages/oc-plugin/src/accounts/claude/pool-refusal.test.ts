import { expect, test } from "bun:test";
import { parsePoolRefusal } from "./pool-refusal";

const refusal = (message: string, extra = {}) => ({ type: "provider.unknown", message, ...extra });

test("a refusal gives its countdown, or the pool host's reset instead of one", () => {
  expect(
    parsePoolRefusal(refusal("cc-proxy: all accounts are spent; retry in 90 seconds")),
  ).toEqual({ retryAfterMs: 90_000 });
  expect(
    parsePoolRefusal(
      refusal("cc-proxy: all accounts are spent; retry in 90 seconds", { retryAfterMs: 5 }),
    ),
  ).toEqual({ retryAfterMs: 5 });
  expect(
    parsePoolRefusal(refusal("cc-proxy: all accounts are spent until 2026-12-12T20:00:00Z")),
  ).toEqual({ retryAfterMs: null, resetAt: Date.parse("2026-12-12T20:00:00Z") });
  expect(parsePoolRefusal(refusal("cc-proxy: all accounts are spent"))).toEqual({
    retryAfterMs: null,
  });
  expect(parsePoolRefusal(refusal("Too many requests", { status: 429 }))).toBeNull();
});
