import { expect, test } from "bun:test";
import { ArkErrors } from "arktype/runtime";
import type { CheckResult, QuotaResponse } from "cc-proxy/control";
import {
  CcProxyCheckOutput,
  CcProxyCheckSchema,
  CcProxyQuotaOutput,
  CcProxyQuotaSchema,
} from "#aot/src/accounts/claude/ccproxy.schema.js";

// cc-proxy's reply types and these Types must agree both ways; a drift fails typecheck here.
// Optional keys count as keys, so a field on one side only fails too.
type Shape<T> = T extends readonly (infer U)[]
  ? Shape<U>[]
  : T extends object
    ? {
        [K in keyof T]-?:
          | Shape<T[K]>
          | (Pick<T, K> extends Required<Pick<T, K>> ? never : "optional");
      }
    : T;
type Same<A, B> = [Shape<A>] extends [Shape<B>]
  ? [Shape<B>] extends [Shape<A>]
    ? true
    : false
  : false;
const quotaAgrees: Same<QuotaResponse, typeof CcProxyQuotaSchema.infer> = true;
const checkAgrees: Same<CheckResult, typeof CcProxyCheckSchema.infer> = true;

const at = "2026-12-04T00:00:00.000Z";
const account: QuotaResponse["accounts"][number] = {
  id: "a1",
  label: "One",
  email: null,
  plan: "max",
  accountUuid: "u1",
  enabled: true,
  state: "limited",
  reason: "weekly window spent",
  eligible: false,
  windows: [
    {
      key: "seven_day",
      utilization: 1.2,
      resetAt: at,
      status: "rejected",
      observedAt: at,
      source: "header",
      fresh: true,
      threshold: 0.95,
    },
  ],
  cooldowns: [{ kind: "limited", reason: "spent", until: at }],
  activeSessions: 0,
};
const quota = {
  at,
  accounts: [account],
  pool: { accounts: 1, eligible: 0, activeSessions: 0, nextResetAt: at },
};

function objects(schema: unknown, found: unknown[] = []): unknown[] {
  if (Array.isArray(schema)) schema.forEach((item) => objects(item, found));
  else if (schema && typeof schema === "object") {
    if ((schema as { type?: unknown }).type === "object") found.push(schema);
    Object.values(schema).forEach((value) => objects(value, found));
  }
  return found;
}

test("a parse drops undeclared keys and refuses values cc-proxy never sends", () => {
  expect(quotaAgrees && checkAgrees).toBe(true);
  expect(CcProxyQuotaSchema({ ...quota, extra: 1 })).toEqual(quota);
  expect(CcProxyCheckSchema({ accountId: "a1", ok: true, steps: [], account })).toEqual({
    accountId: "a1",
    ok: true,
    steps: [],
    account,
  });
  for (const bad of [
    { ...quota, at: "yesterday" },
    { ...quota, accounts: [{ ...account, state: "asleep" }] },
    { ...quota, pool: { ...quota.pool, eligible: -1 } },
  ])
    expect(CcProxyQuotaSchema(bad)).toBeInstanceOf(ArkErrors);
});

test("the RPC output schemas refuse undeclared keys at every level and carry no pattern", () => {
  for (const output of [CcProxyQuotaOutput, CcProxyCheckOutput]) {
    expect(output).not.toHaveProperty("$schema");
    // OpenCode refuses an RPC schema with a pattern.
    expect(JSON.stringify(output)).not.toContain('"pattern"');
    const found = objects(output);
    expect(found.length).toBeGreaterThan(3);
    for (const schema of found) expect(schema).toHaveProperty("additionalProperties", false);
  }
});
