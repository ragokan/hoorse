import "../../arktype.config.ts";
import { type } from "arktype";

/**
 * The plugin's answer to `sessions.settlement`: whether a session and its descendants, quiet and
 * background work included, have settled. Only the plugin can prove it; Hoorse reads this Type.
 * The literal is settlement.ts's `settlement`.
 */
export const SessionSettlement = type({
  settlement: "'subtree-v1'",
  running: "boolean",
  settled: "boolean",
  "reason?": "'deadline' | 'session_missing'",
  // Not settled, but only shell commands have run for five idle minutes: how many.
  "commands?": "number.integer > 0",
});

const { $schema: _, ...output } = SessionSettlement.toJsonSchema({ io: "out" });
/** The RPC's output schema: unlike a parse, it refuses undeclared keys. */
export const SessionSettlementOutput = output;
