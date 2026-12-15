import "../../../arktype.config.ts";
import { type } from "arktype";

// cc-proxy's own `/cc/v1/quota` and `/cc/v1/accounts/:id/check` replies (cc-proxy api.ts), as the
// plugin's `ccproxy.quota.get` and `ccproxy.accounts.check` return them and Hoorse reads them.
// Dates are ISO strings. Utilization is a fraction and can exceed 1 in overage.

/** zod's `datetime({ offset: true })` pattern, as Hoorse's protocol states it. */
const DateSchema = type(
  /^(?:(?:\d\d[2468][048]|\d\d[13579][26]|\d\d0[48]|[02468][048]00|[13579][26]00)-02-29|\d{4}-(?:(?:0[13578]|1[02])-(?:0[1-9]|[12]\d|3[01])|(?:0[469]|11)-(?:0[1-9]|[12]\d|30)|(?:02)-(?:0[1-9]|1\d|2[0-8])))T(?:[01]\d|2[0-3]):[0-5]\d:[0-5]\d(?:\.\d+)?(?:Z|[+-](?:[01]\d|2[0-3]):[0-5]\d)$/,
).configure({ message: "Invalid ISO datetime" });
const FractionSchema = type("0 <= number <= 1");
const UtilizationSchema = type("number >= 0");
const SourceSchema = type("'header' | 'poll'");
const StateSchema = type("'ok' | 'limited' | 'auth_rejected' | 'blocked' | 'error'");
const CooldownKindSchema = type(
  "'auth_rejected' | 'blocked' | 'billing' | 'throttle' | 'limited' | 'renew_backoff'",
);
const CountSchema = type("number.integer >= 0 & number.safe");
export const CcProxyWindowSchema = type({
  key: "string",
  utilization: UtilizationSchema.or("null"),
  resetAt: DateSchema.or("null"),
  status: "string | null",
  observedAt: DateSchema,
  source: SourceSchema,
  fresh: "boolean",
  threshold: FractionSchema,
});
const CcProxyCooldownSchema = type({
  kind: CooldownKindSchema,
  reason: "string",
  until: DateSchema.or("null"),
});
export const CcProxyAccountSchema = type({
  id: "string",
  label: "string",
  email: "string | null",
  plan: "string | null",
  accountUuid: "string | null",
  enabled: "boolean",
  state: StateSchema,
  reason: "string | null",
  eligible: "boolean",
  windows: CcProxyWindowSchema.array(),
  cooldowns: CcProxyCooldownSchema.array(),
  activeSessions: CountSchema,
});
export const CcProxyQuotaSchema = type({
  at: DateSchema,
  accounts: CcProxyAccountSchema.array(),
  pool: {
    accounts: CountSchema,
    eligible: CountSchema,
    activeSessions: CountSchema,
    nextResetAt: DateSchema.or("null"),
  },
});
export const CcProxyCheckSchema = type({
  accountId: "string",
  ok: "boolean",
  steps: [
    {
      step: "'token' | 'renew' | 'profile' | 'usage' | 'identity'",
      ok: "boolean",
      detail: "string",
    },
    "[]",
  ],
  account: CcProxyAccountSchema.or("null"),
});

// The RPC output schemas refuse undeclared keys, so a field cc-proxy adds later fails at the
// plugin; a parse of the same Types drops them, so an older Hoorse still reads a newer plugin.
// OpenCode refuses `pattern` in an RPC schema ("Patterns may block validation"), so dates are
// strings there and ISO dates only when parsed; no field of these replies is named "pattern".
const rpcSchema = <T>(schema: T): T =>
  JSON.parse(
    JSON.stringify(schema, (key, value: unknown) =>
      key === "pattern" || key === "$schema" ? undefined : value,
    ),
  );
export const CcProxyQuotaOutput = rpcSchema(CcProxyQuotaSchema.toJsonSchema({ io: "out" }));
export const CcProxyCheckOutput = rpcSchema(CcProxyCheckSchema.toJsonSchema({ io: "out" }));
