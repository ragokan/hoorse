import type { Context } from "@opencode/plugin/promise/plugin";
import { problemTransition, recordDiagnostic } from "../runtime/diagnostics.js";

type BudgetReason =
  | "settlement_deadline"
  | "settlement_cancelled"
  | "settlement_native_unavailable";
interface BudgetState {
  context: { ctx: Context; now: () => number };
  transition: ReturnType<typeof problemTransition>;
  lastFailureAt?: number;
}

const key = Symbol.for("opencode-improved.settlement-diagnostics.v2");
const globals = globalThis as typeof globalThis & {
  [key]?: { budgets: Map<string, BudgetState>; retired: Set<string> };
};
// Location modules and reloads share bounded observability, never proof or admission state.
const state = (globals[key] ??= { budgets: new Map(), retired: new Set() });
const quietMs = 12 * 60 * 60_000;
const incidentGapMs = 120_000; // Twice Hoorse's maximum completion backoff.
export const RETIREMENT_INFO_LIMIT = 20;

/** Consecutive unfinished proofs for 30 s are actionable; a normal reply ends the incident. */
export async function settlementBudget(
  ctx: Context,
  rootID: string,
  reason: BudgetReason | undefined,
  now: () => number = Date.now,
) {
  let entry = state.budgets.get(rootID);
  if (!entry) {
    if (reason === undefined) return;
    const context = { ctx, now };
    entry = {
      context,
      transition: problemTransition(() => context.ctx, {
        code: "settlement.proof_budget_exhausted",
        message:
          `Completion proof for session ${rootID.slice(0, 128)} repeatedly could not finish because native reads were unavailable, its deadline expired, or its caller cancelled. ` +
          "Completion remains pending; check OpenCode and large trees, and archive finished workers or restore missing folders.",
        fields: { sessionID: rootID },
        graceMs: 30_000,
        quietMs,
        now: () => context.now(),
      }),
    };
    state.budgets.set(rootID, entry);
    if (state.budgets.size > 256) state.budgets.delete(state.budgets.keys().next().value!);
  }
  entry.context.ctx = ctx;
  entry.context.now = now;
  if (reason === undefined) {
    entry.lastFailureAt = undefined;
    await entry.transition.recovered();
    return;
  }
  const at = now();
  if (entry.lastFailureAt !== undefined && at - entry.lastFailureAt > incidentGapMs)
    await entry.transition.recovered();
  entry.lastFailureAt = at;
  await entry.transition.failed("authoritative_read", undefined, reason);
}

/** One count per proof root, at most twenty per process, to leave room for failure transitions. */
export async function reportRetiredMembers(ctx: Context, rootID: string, memberCount: number) {
  if (!memberCount || state.retired.has(rootID) || state.retired.size >= RETIREMENT_INFO_LIMIT)
    return;
  state.retired.add(rootID);
  await recordDiagnostic(ctx, {
    code: "settlement.member_retired",
    message: `Completed missing-folder members retired from this notification proof: ${memberCount}. Fresh idle work/input checks passed.`,
    state: "recovered",
    stage: "authoritative_read",
    reason: "location_missing_idle",
    sessionID: rootID.slice(0, 128),
    attempts: 1,
  });
}
