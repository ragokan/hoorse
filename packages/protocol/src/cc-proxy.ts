import {
  CcProxyAccountSchema,
  CcProxyCheckSchema,
  CcProxyQuotaSchema,
  CcProxyWindowSchema,
} from "opencode-improved/ccproxy-schema";

// cc-proxy's quota and check replies, as opencode-improved's `ccproxy.quota.get` and
// `ccproxy.accounts.check` return them: the plugin checks its output against the same Types.
export { CcProxyAccountSchema, CcProxyCheckSchema, CcProxyQuotaSchema, CcProxyWindowSchema };
export type CcProxyQuota = typeof CcProxyQuotaSchema.infer;
export type CcProxyAccount = typeof CcProxyAccountSchema.infer;
export type CcProxyWindow = typeof CcProxyWindowSchema.infer;
export type CcProxyCheck = typeof CcProxyCheckSchema.infer;
