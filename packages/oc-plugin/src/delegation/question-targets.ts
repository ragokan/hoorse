import type { Context } from "@opencode/plugin/promise/plugin";
import { Error as ToolError } from "@opencode/plugin/promise/tool";
import { locked } from "../runtime/locks.js";
import { json, recordOrEmpty } from "./values.js";
import type { PendingAttention } from "./attention-wire.js";
import { Generation, QuestionTarget } from "#aot/src/delegation/delegation.schema.js";

const MAX_TARGETS = 128;

/**
 * Question routes per delegated root: one record holding at most MAX_TARGETS entries, replaced
 * atomically. `generation` is a durable watermark, the newest observation applied to the root: a
 * slower, older observation can never overwrite a newer one, however long it runs.
 */
interface QuestionTarget {
  formID: string;
  hostID: string;
  sessionID: string;
  ambiguous?: true;
}

function targetKey(rootID: string) {
  return `delegation/question-targets/${rootID}`;
}

function targetRecord(value: unknown): { generation: number; targets: QuestionTarget[] } {
  const record = recordOrEmpty(value);
  const targets: QuestionTarget[] = [];
  if (Array.isArray(record.targets))
    for (const candidate of record.targets.slice(0, MAX_TARGETS)) {
      // A remote route (0.8.11) is not followed; such a target is dropped.
      if (!QuestionTarget.allows(candidate)) continue;
      const item = candidate as typeof candidate & { ambiguous?: unknown };
      targets.push({
        formID: item.formID,
        hostID: item.hostID,
        sessionID: item.sessionID,
        ...(item.ambiguous === true ? { ambiguous: true as const } : {}),
      });
    }
  return {
    generation: Generation.allows(record.generation) ? record.generation : 0,
    targets,
  };
}

/** An observed owner is a lookup hint, never an approval capability. */
export async function observedQuestionTarget(ctx: Context, rootID: string, formID: string) {
  const value = await ctx.storage.get(targetKey(rootID));
  if (value === undefined) return;
  const target = targetRecord(value).targets.find((item) => item.formID === formID);
  if (target === undefined) return;
  if (target.ambiguous === true) throw new ToolError({ message: "Question route is ambiguous" });
  return { hostID: target.hostID, sessionID: target.sessionID };
}

const generationKey = Symbol.for("opencode-improved.question-target-generation.v1");
const generationGlobals = globalThis as typeof globalThis & { [generationKey]?: { last: number } };
/** One counter for every root, shared across Locations and hot reloads: no per-root state to evict. */
const issued = (generationGlobals[generationKey] ??= { last: 0 });

/**
 * Assigned before the observation reads anything, so start order decides which one is newer.
 * Always above the root's stored watermark and above every generation issued before it.
 */
export async function beginQuestionObservation(ctx: Context, rootID: string) {
  const stored = targetRecord(await ctx.storage.get(targetKey(rootID))).generation;
  // Synchronous after the read: concurrent starts receive distinct, increasing values.
  issued.last = Math.max(issued.last, stored) + 1;
  return issued.last;
}

function sameTarget(a: QuestionTarget, b: QuestionTarget) {
  return a.hostID === b.hostID && a.sessionID === b.sessionID;
}

/** Two different owners for one form ID stay ambiguous until a complete observation resolves it. */
function combineTarget(prior: QuestionTarget | undefined, target: QuestionTarget): QuestionTarget {
  if (prior === undefined) return target;
  return prior.ambiguous === true || !sameTarget(prior, target)
    ? { ...target, ambiguous: true }
    : target;
}

/**
 * A complete observation proves what is pending, so it replaces the targets and prunes settled
 * forms. An incomplete one only adds to them: routes it could not re-verify stay usable, with the
 * oldest evicted past the bound. Either way the record keeps the newest generation applied.
 */
export async function recordQuestionTargets(
  ctx: Context,
  rootID: string,
  generation: number,
  inputs: PendingAttention[],
  complete: boolean,
) {
  const observed = new Map<string, QuestionTarget>();
  for (const input of inputs) {
    if (input.kind !== "question") continue;
    const target: QuestionTarget = {
      formID: input.requestID,
      hostID: input.hostID,
      sessionID: input.sessionID,
    };
    observed.set(target.formID, combineTarget(observed.get(target.formID), target));
  }
  const key = targetKey(rootID);
  await locked(key, async () => {
    const stored = targetRecord(await ctx.storage.get(key));
    // A newer observation already applied: this one is stale, whatever it found.
    if (stored.generation > generation) return;
    const merged = new Map<string, QuestionTarget>(
      complete ? [] : stored.targets.map((target) => [target.formID, target]),
    );
    for (const target of observed.values()) {
      const prior = merged.get(target.formID);
      merged.delete(target.formID);
      merged.set(target.formID, combineTarget(prior, target));
    }
    for (const oldest of merged.keys()) {
      if (merged.size <= MAX_TARGETS) break;
      merged.delete(oldest);
    }
    // Always persist, even an empty or unchanged result: the watermark is what orders every older
    // observation still in flight, so it must never be removed or skipped. One bounded key per root.
    await ctx.storage.set(key, json({ generation, targets: [...merged.values()] }));
  });
}
