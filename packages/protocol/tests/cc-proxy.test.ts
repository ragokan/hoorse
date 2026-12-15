import { expect, test } from "bun:test";
import fixture from "../../../test-utils/fixtures/cc-proxy.json";
import { CcProxyQuotaSchema, CcProxyCheckSchema } from "../src/cc-proxy.js";

test("cc-proxy quota and Check fixtures retain the upstream units and shapes", () => {
  expect(CcProxyQuotaSchema.assert(fixture.quota)).toEqual<typeof fixture.quota>(fixture.quota);
  expect(CcProxyCheckSchema.assert(fixture.check)).toEqual<typeof fixture.check>(fixture.check);
  const invalid = structuredClone(fixture.quota);
  invalid.accounts[0]!.windows[0]!.utilization = -0.1;
  expect(CcProxyQuotaSchema.allows(invalid)).toBe(false);
  expect(CcProxyQuotaSchema.allows({ ...fixture.quota, at: 123 })).toBe(false);
  for (const source of ["peer:mini", "remote"]) {
    const unknown = structuredClone(fixture.quota);
    unknown.accounts[0]!.windows[0]!.source = source;
    expect(CcProxyQuotaSchema.allows(unknown)).toBe(false);
  }
});

test("overage fractions remain valid", () => {
  expect(CcProxyQuotaSchema.assert(fixture.quotaOverage)).toEqual<typeof fixture.quotaOverage>(
    fixture.quotaOverage,
  );
  const invalid = structuredClone(fixture.quotaOverage);
  invalid.accounts[0]!.windows[0]!.utilization = Infinity;
  expect(CcProxyQuotaSchema.allows(invalid)).toBe(false);
});
