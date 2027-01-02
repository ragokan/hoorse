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
