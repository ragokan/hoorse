import "@hoorse/protocol/arktype.config";
import { type } from "arktype";

const credits = "number >= 0";
const windowSchema = type({
  durationSeconds: "number > 0",
  used: credits,
  limit: credits,
  remaining: credits,
  /** Epoch milliseconds, UTC. */
  resetsAt: "number",
});
export type OpenDesignWindow = typeof windowSchema.infer;

export const OpenDesignQuotaSchema = type({
  plan: "string <= 32",
  observedAt: "number",
  windows: windowSchema.array().atMostLength(8),
  /** True when the account API could not be read and this is the last good reading. */
  stale: "boolean",
});
export type OpenDesignQuota = typeof OpenDesignQuotaSchema.infer;

/**
 * The daemon reads OpenDesign's account API with the control key in ~/.amr/config.json, so only
 * this reading leaves it: credits and reset times, never the key or anything naming the account.
 * A new request name, because an older daemon would not know a field on another usage request.
 * `refresh` is a card's Refresh: the daemon calls the account API if its stored quota is over a minute old.
 */
export const OpenDesignUsageRequest = type({
  type: "'usage.opendesign.get.request'",
  requestId: "string",
  "refresh?": "boolean",
});
export const OpenDesignUsageResponse = type({
  type: "'usage.opendesign.get.response'",
  // Null when this host has no OpenDesign control key: the feature is hidden there.
  payload: { requestId: "string", quota: OpenDesignQuotaSchema.or("null") },
});
