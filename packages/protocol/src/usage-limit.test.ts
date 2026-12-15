import { expect, test } from "bun:test";
import { poolUsageLimit, poolUsageLimitRetryAt } from "./usage-limit";

const launch = {
  type: "provider.unknown",
  message:
    "Claude Code process exited with code 75. stderr: All accounts are spent; retry in 3798 seconds\n",
};
const diagnostic =
  "cc-proxy: no eligible accounts under the configured pool limits; retry in 120 seconds";

test("recognizes the native Claude launch refusal and preserves its countdown", () => {
  expect(poolUsageLimit(launch)).toEqual({ retryAfterMs: 3_798_000 });
  expect(poolUsageLimit({ ...launch, message: launch.message.trimEnd() })).toEqual({
    retryAfterMs: 3_798_000,
  });
  expect(
    poolUsageLimit({ ...launch, message: launch.message + "cat: write error: Broken pipe\n" }),
  ).toEqual({ retryAfterMs: 3_798_000 });
  expect(
    poolUsageLimit({
      ...launch,
      message: "Claude Code process exited with code 75. stderr: All accounts are spent\n",
    }),
  ).toEqual({ retryAfterMs: null });
});

test("recognizes the exact cc-proxy cause in native messages and structured response bodies", () => {
  expect(poolUsageLimit({ type: "provider.unknown", message: diagnostic })).toEqual({
    retryAfterMs: 120_000,
  });
  expect(
    poolUsageLimit({
      type: "provider.rate-limit",
      message: "Temporary throttle; retry in 9 seconds",
      status: 429,
      response: { body: JSON.stringify({ type: "error", error: { message: diagnostic } }) },
    }),
  ).toEqual({ retryAfterMs: 120_000 });
  expect(
    poolUsageLimit({
      ...launch,
      response: { body: JSON.stringify({ error: { message: diagnostic } }) },
    }),
  ).toEqual({ retryAfterMs: 120_000 });
  expect(
    poolUsageLimit({
      ...launch,
      response: {
        body: JSON.stringify({
          error: { message: "cc-proxy: no eligible accounts under the configured pool limits" },
        }),
      },
    }),
  ).toEqual({ retryAfterMs: null });
  expect(
    poolUsageLimit({
      type: "provider.unknown",
      message: `API Error: 429 ${JSON.stringify({ error: { message: diagnostic } })}`,
    }),
  ).toEqual({ retryAfterMs: 120_000 });
  expect(
    poolUsageLimit({
      type: "provider.unknown",
      message: `API Error:429 ${JSON.stringify({ error: { message: diagnostic } })}`,
    }),
  ).toEqual({ retryAfterMs: 120_000 });
});

test("recognizes pool text when the provider response is unreadable", () => {
  for (const response of [null, { body: 429 }]) {
    expect(
      poolUsageLimit({ type: "provider.unknown", status: 429, message: diagnostic, response }),
    ).toEqual({
      retryAfterMs: 120_000,
    });
  }
});

test("recognizes a remote pool host's reset time", () => {
  // cc-proxy names the reset instead of a countdown for a host on remotePool (proxy/attempt.ts).
  const resetAt = Date.parse("2026-12-06T19:00:00.000Z");
  const message = "cc-proxy: all accounts are spent until 2026-12-06T19:00:00.000Z";
  const body = JSON.stringify({ type: "error", error: { type: "rate_limit_error", message } });
  for (const error of [
    { type: "provider.unknown", message },
    { type: "provider.rate-limit", message: "Request refused", status: 429, response: { body } },
    { type: "provider.unknown", message: `API Error: 429 ${body}` },
  ]) {
    const limit = poolUsageLimit(error);
    expect(limit).toEqual({ retryAfterMs: null, resetAt });
    expect(poolUsageLimitRetryAt(limit!, resetAt - 3_600_000)).toBe(resetAt);
    expect(poolUsageLimitRetryAt(limit!)).toBe(resetAt);
  }
  expect(
    poolUsageLimit({
      type: "provider.unknown",
      message: "cc-proxy: all accounts are spent until 2026-13-45T99:00:00.000Z",
    }),
  ).toEqual({ retryAfterMs: null });
  for (const text of ["cc-proxy: all accounts are spent until tomorrow", `${message}; unrelated`])
    expect(poolUsageLimit({ type: "provider.unknown", message: text })).toBeNull();
});

test("recognizes the hard-spent proxy wording without changing legacy or unrelated failure handling", () => {
  const message = "cc-proxy: all accounts are spent; retry in 120 seconds";
  const body = JSON.stringify({ type: "error", error: { type: "rate_limit_error", message } });
  for (const error of [
    { type: "provider.unknown", message },
    { type: "provider.rate-limit", message, status: 429 },
    { type: "provider.rate-limit", message: "Request refused", status: 429, response: { body } },
    { type: "provider.unknown", message: `API Error: 429 ${body}` },
    { type: "provider.unknown", message: `API Error:429 ${body}` },
  ]) {
    expect(poolUsageLimit(error)).toEqual({ retryAfterMs: 120_000 });
  }
  expect(
    poolUsageLimit({ type: "provider.unknown", message: "cc-proxy: all accounts are spent" }),
  ).toEqual({ retryAfterMs: null });
  for (const error of [
    { type: "provider.auth", message, status: 401 },
    { type: "tool.execution", message },
    { type: "provider.rate-limit", message, status: 529 },
    { type: "provider.unknown", message: `API Error: 529 ${body}` },
    { type: "provider.unknown", message: `${message}; unrelated failure` },
    { type: "provider.unknown", message: `Example: ${message}` },
    {
      type: "provider.unknown",
      message: "Failure",
      response: {
        body: JSON.stringify({ example: message, error: { message: "Temporary throttle" } }),
      },
    },
  ]) {
    expect(poolUsageLimit(error)).toBeNull();
  }
});

test.each(["tool.execution", "provider.auth", "provider.internal", "unknown"])(
  "does not turn a %s envelope into a pool warning",
  (type) => {
    for (const error of [
      { type, message: diagnostic },
      {
        type,
        message: "Failure",
        response: { body: JSON.stringify({ error: { message: diagnostic } }) },
      },
    ]) {
      expect(poolUsageLimit(error)).toBeNull();
    }
  },
);

test.each([401, 403, 529])("does not override HTTP %i with a quoted pool diagnostic", (status) => {
  for (const error of [
    { type: "provider.unknown", message: diagnostic, status },
    {
      type: "provider.rate-limit",
      message: "Failure",
      status,
      response: { body: JSON.stringify({ error: { message: diagnostic } }) },
    },
    {
      type: "provider.unknown",
      message: `API Error: ${status} ${JSON.stringify({ error: { message: diagnostic } })}`,
    },
  ]) {
    expect(poolUsageLimit(error)).toBeNull();
  }
});

test("only the parsed error.message identifies a structured pool refusal", () => {
  for (const body of [
    JSON.stringify({ example: diagnostic, error: { message: "Temporary throttle" } }),
    JSON.stringify({ message: diagnostic }),
    JSON.stringify({ error: { message: `Example: "${diagnostic}"` } }),
    JSON.stringify({ codeExample: { error: { message: diagnostic } } }),
    diagnostic,
  ]) {
    expect(
      poolUsageLimit({ type: "provider.rate-limit", message: "Failure", response: { body } }),
    ).toBeNull();
    expect(
      poolUsageLimit({ type: "provider.unknown", message: `API Error: 429 ${body}` }),
    ).toBeNull();
  }
});

test("refuses diagnostic examples and unknown crash suffixes", () => {
  for (const message of [
    launch.message + "Segmentation fault",
    launch.message.trimEnd() + " and then an unrelated crash",
    launch.message + "cat: write error: Broken pipe\nSegmentation fault",
    launch.message + "cat: unrelated error\n",
    diagnostic + "\nSegmentation fault",
    diagnostic + "; unrelated failure",
    `Example: "${diagnostic}"`,
    `Example: ${launch.message}`,
    `API Error: 429 ${JSON.stringify({ error: { message: diagnostic } })}\nSegmentation fault`,
  ]) {
    expect(poolUsageLimit({ type: "provider.unknown", message })).toBeNull();
  }
});

test("does not label other quota, throttle, process, or nested-cause failures as pool exhaustion", () => {
  for (const error of [
    null,
    undefined,
    "All accounts are spent; retry in 3798 seconds",
    { type: "provider.quota", message: "Usage limit reached", status: 429 },
    { type: "provider.rate-limit", message: "Please retry in 10 seconds", status: 429 },
    {
      type: "provider.internal",
      message: "Server is temporarily limiting requests (not your usage limit)",
    },
    { ...launch, type: "tool.execution" },
    { ...launch, message: launch.message.replace("code 75", "code 750") },
    { ...launch, message: launch.message.replace("code 75", "code 23") },
    { ...launch, message: "Claude Code process exited with code 75. stderr: Launcher unavailable" },
    { ...launch, message: "All accounts are spent; retry in 3798 seconds" },
    { type: "provider.unknown", message: "Failed", cause: launch },
    { type: "provider.unknown", message: "no eligible accounts under the configured pool limits" },
    {
      type: "provider.unknown",
      message: "cc-proxy: no eligible accounts under the configured pool limitsXYZ",
    },
    {
      ...launch,
      response: { body: "Transient 429; retry in 1 seconds" },
      message: "Unrelated failure",
    },
  ]) {
    expect(poolUsageLimit(error)).toBeNull();
  }
});

test("prefers a valid native retry delay without accepting unsafe countdown arithmetic", () => {
  expect(poolUsageLimit({ ...launch, retryAfterMs: 45_000 })).toEqual({ retryAfterMs: 45_000 });
  expect(poolUsageLimit({ ...launch, retryAfterMs: 0 })).toEqual({ retryAfterMs: 0 });
  expect(poolUsageLimit({ ...launch, retryAfterMs: Number.MAX_SAFE_INTEGER })).toEqual({
    retryAfterMs: Number.MAX_SAFE_INTEGER,
  });
  for (const retryAfterMs of [-1, 0.5, NaN, Infinity, Number.MAX_SAFE_INTEGER + 1, "9000"]) {
    expect(poolUsageLimit({ ...launch, retryAfterMs })).toEqual({ retryAfterMs: 3_798_000 });
  }
  for (const seconds of ["9007199254740991", "9".repeat(400)]) {
    expect(poolUsageLimit({ ...launch, message: launch.message.replace("3798", seconds) })).toEqual(
      { retryAfterMs: null },
    );
  }
  expect(
    poolUsageLimit({
      type: "provider.unknown",
      message: "cc-proxy: no eligible accounts under the configured pool limits",
    }),
  ).toEqual({ retryAfterMs: null });
});

test("anchors a countdown to the recorded failure and never turns an invalid delay into a retry time", () => {
  expect(poolUsageLimitRetryAt({ retryAfterMs: 3_798_000 }, 1_000)).toBe(3_799_000);
  expect(poolUsageLimitRetryAt({ retryAfterMs: 3_798_000 })).toBeNull();
  for (const recordedAt of [NaN, Infinity, -1, Number.MAX_SAFE_INTEGER])
    expect(poolUsageLimitRetryAt({ retryAfterMs: 3_798_000 }, recordedAt)).toBeNull();
  for (const retryAfterMs of [-1, 0.5, NaN, Infinity, Number.MAX_SAFE_INTEGER + 1])
    expect(poolUsageLimitRetryAt({ retryAfterMs }, 1_000)).toBeNull();
});
