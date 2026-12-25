import { StoredCleanupRetry, StoredSweepRetry } from "#aot/src/delegation/delegation.schema.js";
import { ArkErrors } from "arktype/runtime";
import { isAttentionNotice } from "./attention.js";
import { locked } from "../runtime/locks.js";
import type { Context } from "@opencode/plugin/promise/plugin";
import type { SessionInfo } from "@opencode/client";
import { edges, hostID } from "./state.js";
import type { OwnServiceClient } from "../runtime/own-service.js";
import { serviceRole } from "../runtime/service-role.js";
import { ownService } from "./service.js";
import { runtime } from "./runtime.js";
import { ArchiveError, archiveProblem } from "./archive-error.js";
import { archive } from "./archive-tree.js";
import { Effect, Schedule } from "effect";
import { joined, scopedPromise } from "../runtime/promise";
import { diagnosticReason } from "../runtime/problems";
import {
  recordDiagnostic,
  reportDiagnosticProblem,
  type DiagnosticStage,
} from "../runtime/diagnostics";
import { autoArchiveAfterMs, readyForAutomaticArchive } from "./terminal.js";
import { activeAutomation, automationRunSession } from "./automations.js";
import { activeWork, JobsUnreadableError, working } from "./active-work.js";
import { isSessionNotFound } from "./native-errors.js";
import { readCatalog } from "./native-catalog.js";
import { hasPendingPoolAdmission, hasPoolRecovery } from "../accounts/claude/auto-resume";
import {
  cleanupLimits,
  admitCleanup,
  cleanupTrees,
  saveCleanupCursor,
  unsettledCleanupTree,
} from "./cleanup-sweep.js";

const coordinators = runtime.cleanup;
const sweepRetryKey = "delegation/cleanup-sweep-retry";
const cursorKey = "delegation/cleanup-cursor";
const sweepFailure = {
  code: "automatic_archive_sweep_failed",
  message: "Automatic archive prerequisite unavailable; pass skipped",
};

type SweepRetry = typeof StoredSweepRetry.infer;

function retryDelay(attempts: number) {
  return attempts === 5 ? 12 * 60 * 60_000 : 30_000 * 2 ** attempts;
}

const positive = (count: number) => Number.isSafeInteger(count) && count > 0;

export function sweepRetry(value: unknown): SweepRetry | undefined {
  const retry = StoredSweepRetry(value);
  if (retry instanceof ArkErrors) return undefined;
  return positive(retry.attempts) && positive(retry.failures) && Number.isFinite(retry.after)
    ? retry
    : undefined;
}

async function cleanupSnapshot(ctx: Context, signal: AbortSignal) {
  const value = await ctx.storage.get(sweepRetryKey);
  const retry = sweepRetry(value);
  if (retry && Date.now() < retry.after) return undefined;
  let stage: DiagnosticStage = "service";
  try {
    const client = await ownService(signal);
    stage = "catalog";
    const { present, catalog } = await currentSessions(client, signal);
    stage = "active";
    // Running work is executing sessions and sessions that own a running background job. A work set
    // that could not be read completely is no safe current set: skip the pass, like any prerequisite.
    const work = await activeWork(client, signal);
    if (work.unreadable) throw new JobsUnreadableError();
    signal.throwIfAborted();
    if (retry) {
      await ctx.storage.remove(sweepRetryKey);
      await recordDiagnostic(ctx, {
        ...sweepFailure,
        state: "recovered",
        stage: retry.stage,
        reason: diagnosticReason({ code: retry.reason }),
        attempts: retry.failures,
      });
    }
    return { client, present, catalog, work };
  } catch (error) {
    signal.throwIfAborted();
    const reason = diagnosticReason(error);
    if (reason === "service_owner_mismatch") return undefined;
    const attempts = Math.min((retry?.attempts ?? 0) + 1, 5);
    const failures = (retry?.failures ?? 0) + 1;
    const failure = { ...sweepFailure, stage, reason };
    await ctx.storage.set(sweepRetryKey, {
      attempts,
      failures,
      after: Date.now() + retryDelay(attempts),
      stage,
      reason,
      ...(!retry ? { problemDeferred: true } : {}),
    });
    // Let the first scheduled retry decide whether to retain a problem. The durable retry
    // row, unlike problemTransition's in-memory state, survives a plugin reload.
    if (!retry)
      await recordDiagnostic(
        ctx,
        { ...failure, state: "failed", attempts: 1 },
        { retainProblem: false },
      );
    else if (failures === 2 && retry.problemDeferred) reportDiagnosticProblem(failure);
    // A partial or previously successful catalog is not a safe current work set. Skip this pass.
    return undefined;
  }
}

type Retry = typeof StoredCleanupRetry.infer;

export function currentRetry(value: unknown, operationID: string): Retry | undefined {
  const retry = StoredCleanupRetry(value);
  if (retry instanceof ArkErrors || retry.operationID !== operationID) return undefined;
  return positive(retry.attempts) && Number.isFinite(retry.after) ? retry : undefined;
}

async function recordCleanupFailure(
  ctx: Context,
  retryKey: string,
  retry: Retry | undefined,
  sessionID: string,
  operationID: string,
  reason: string,
) {
  // Five bounded attempts, then a 12-hour safety-net cadence. A new delegation resets it.
  const attempts = Math.min((retry?.attempts ?? 0) + 1, 5);
  await ctx.storage.set(retryKey, {
    operationID,
    attempts,
    after: Date.now() + retryDelay(attempts),
  });
  archiveProblem({
    code: "automatic_archive_unknown",
    message: `Automatic archive for session ${sessionID} could not complete (stage=cleanup, reason=${reason}).`,
  });
}

async function currentSessions(
  client: Awaited<ReturnType<typeof ownService>>,
  signal: AbortSignal,
) {
  // The native catalog is the durable cleanup work set, not historical delegation receipts.
  // Omit parentID to include children, and consume every page before treating absence as settled.
  const present = new Set<string>();
  const catalog = new Map<string, SessionInfo>();
  for (const archived of [false, true])
    await readCatalog(client, archived, signal, (session) => {
      catalog.set(session.id, session);
      if (!archived) present.add(session.id);
    });
  // Archived rows provide connectivity/safety only; they never become cleanup work.
  return { present, catalog };
}

function sameTerminalWindow(current: SessionInfo, previous: SessionInfo, afterMs: number) {
  return (
    current.time.idle === previous.time.idle &&
    current.time.busy === previous.time.busy &&
    readyForAutomaticArchive(current, afterMs)
  );
}

/**
 * An archive refusing to proceed is a hold: the tree stays and the next sweep asks again. A hold
 * Any failure that could not verify archive state is the caller's to handle.
 */
function holdOrRethrow(error: unknown) {
  if (!(error instanceof ArchiveError) || error.code === "unknown") throw error;
  return error.code;
}

/**
 * The final guard before an archive: the terminal window is the one that was admitted, and nothing
 * runs for the session now. Unreadable jobs mean possibly working: hold, and the next sweep asks again.
 */
async function stillIdle(
  client: OwnServiceClient,
  current: SessionInfo,
  previous: SessionInfo,
  afterMs: number,
  signal: AbortSignal,
) {
  if (!sameTerminalWindow(current, previous, afterMs)) return false;
  const fresh = await activeWork(client, signal);
  return !fresh.unreadable && !working(fresh, current.id);
}

export async function sweep(
  ctx: Context,
  afterMs: number,
  signal: AbortSignal,
  onHold: (reason: string, sessionID?: string) => void = () => {},
) {
  const recorded = await edges(ctx);
  const latest = new Map(
    recorded.toSorted((a, b) => a.createdAt - b.createdAt).map((edge) => [edge.sessionID, edge]),
  );
  const local = [...latest.values()];
  if (local.length === 0) return onHold("no_local_candidates");
  const snapshot = await cleanupSnapshot(ctx, signal);
  if (!snapshot) return onHold("snapshot_unavailable");
  const { client, present, catalog, work } = snapshot;
  const trees = cleanupTrees(
    catalog,
    (child) =>
      !working(work, child.id) &&
      (child.time.archived !== undefined || readyForAutomaticArchive(child, afterMs)) &&
      (latest.has(child.id) || automationRunSession(child.id)),
  );
  const cursor = await ctx.storage.get(cursorKey);
  const pass = await admitCleanup(
    ctx,
    local.filter((edge) => present.has(edge.sessionID)),
    cursor,
    trees,
  );
  const { queue } = pass;
  // No eligibility observation survives this pass. Confirmation must read current native state.
  const pending = new Map<string, Promise<string | undefined>>();
  const settled = new Set<string>();
  let preliminaryMembers = pass.preliminaryMembers;
  let archiveMembers = pass.archiveMembers;
  let admitted = 0;
  let last: string | undefined;
  try {
    for (const edge of queue) {
      if (admitted === cleanupLimits.candidates || archiveMembers === 0) break;
      signal.throwIfAborted();
      const previous = last;
      admitted++;
      last = edge.sessionID;
      if (working(work, edge.sessionID)) {
        onHold("execution_or_job", edge.sessionID);
        continue;
      }
      const branch = trees.get(edge.sessionID);
      if (!unsettledCleanupTree(branch, settled)) {
        onHold("tree_ineligible_or_settled", edge.sessionID);
        continue;
      }
      const tree = branch.members();
      if (
        branch.eligible &&
        (tree.filter((child) => !pending.has(child.id)).length > preliminaryMembers ||
          tree.length * 2 > archiveMembers)
      ) {
        // Resume AT an unfunded candidate, not after a full round of held readers.
        // Otherwise an ordinary archived-history tree can be deferred forever.
        last = previous;
        admitted--;
        break;
      }
      const manifest = { automaticSessionIDs: tree.map((child) => child.id) };
      const retryKey = `delegation/cleanup-retry/${edge.sessionID}`;
      const saved = await ctx.storage.get(retryKey);
      const retry = currentRetry(saved, edge.operationID);
      if (retry && Date.now() < retry.after) continue;
      try {
        await locked(
          `cleanup/${edge.sessionID}`,
          async () => {
            signal.throwIfAborted();
            const session = await client.session.get({ sessionID: edge.sessionID }, { signal });
            if (session.time.archived !== undefined || !readyForAutomaticArchive(session, afterMs))
              return onHold("terminal_window", edge.sessionID);
            if (!branch.eligible) return onHold("tree_ineligible", edge.sessionID);
            const unread = tree.filter((child) => !pending.has(child.id));
            if (unread.length > preliminaryMembers) return;
            for (const child of tree) {
              // Success can still owe its completion notice; other terminal outcomes
              // need only the pre-row hold beside the fresh native automation check.
              if (
                await (child.outcome === "succeeded"
                  ? hasPoolRecovery(ctx, child.id)
                  : hasPendingPoolAdmission(ctx, child.id))
              )
                return onHold("recovery", child.id);
              let read = pending.get(child.id);
              if (!read) {
                preliminaryMembers--;
                read = joined(
                  [
                    client.session.form.list({ sessionID: child.id }, { signal }),
                    client.permission.list({ sessionID: child.id }, { signal }),
                    client.session.inbox.list({ sessionID: child.id }, { signal }),
                    activeAutomation(client, child.id, signal),
                  ],
                  signal,
                ).then(([forms, permissions, inbox, scheduled]) => {
                  if (forms.length) return "forms";
                  if (scheduled) return "automation";
                  if (permissions.length) return "permissions";
                  // A passive notice mirrors a request that holds the tree in the native tree.
                  return inbox.some((item) => !isAttentionNotice(item)) ? "inbox" : undefined;
                });
                pending.set(child.id, read);
              }
              const hold = await read;
              if (hold) return onHold(hold, child.id);
            }
            const current = await client.session.get({ sessionID: session.id }, { signal });
            if (!(await stillIdle(client, current, session, afterMs, signal)))
              return onHold("execution_or_terminal_window_changed", edge.sessionID);
            // Bound member work across BOTH native archive calls, not just the candidate loop.
            if (tree.length * 2 > archiveMembers) return;
            archiveMembers -= tree.length * 2;
            try {
              const inspected = await archive({
                ...manifest,
                ctx,
                target: current,
                mode: "automatic",
                signal,
              });
              if (inspected.status !== "confirmation-required") return;
              if (
                inspected.inspection.sessions.some(
                  (child) =>
                    child.running ||
                    child.forms.length ||
                    child.permissions.length ||
                    child.inbox.some((item) => !isAttentionNotice(item)),
                )
              )
                return onHold("archive_inspection_unsafe", edge.sessionID);
              const archived = await archive({
                ...manifest,
                ctx,
                target: current,
                expectedTreeRevision: inspected.expectedTreeRevision,
                mode: "automatic",
                signal,
              });
              if ("sessionIDs" in archived) archived.sessionIDs.forEach((id) => settled.add(id));
            } catch (error) {
              onHold(holdOrRethrow(error), edge.sessionID);
            }
          },
          signal,
        );
        if (saved !== undefined) await ctx.storage.remove(retryKey);
      } catch (error) {
        if (signal.aborted) throw error;
        const reason = diagnosticReason(error);
        if (reason === "service_owner_mismatch") return;
        onHold(reason, edge.sessionID);
        if (isSessionNotFound(error)) continue;
        await recordCleanupFailure(ctx, retryKey, retry, edge.sessionID, edge.operationID, reason);
      }
    }
  } finally {
    // Stable IDs, rather than an array offset, survive insertion, removal, reload and cancellation.
    // Small complete passes need no cursor write (and safety holds never create retry state).
    await saveCleanupCursor(ctx, cursor, last, admitted, pass, trees, signal);
  }
}

export async function startCleanup(ctx: Context) {
  if (serviceRole(process.argv) !== "owner") return;
  if (runtime.owner.closed) throw new Error("Delegation service is shut down");
  const id = await hostID(ctx);
  const afterMs = autoArchiveAfterMs(ctx.options);
  const existing = coordinators.get(id);
  if (existing !== undefined) {
    existing.ctx = ctx;
    existing.afterMs = afterMs;
    return;
  }
  const coordinator = { ctx, afterMs };
  // A pass reads every delegation record and the whole session catalog: 60 ms of CPU with 3,000 records.
  const interval = Math.max(25, Math.min(afterMs / 4, 120_000));
  runtime.owner.fork(
    scopedPromise((signal) =>
      locked(
        `cleanup-sweep/${id}`,
        () => sweep(coordinator.ctx, coordinator.afterMs, signal),
        signal,
      ),
    ).pipe(
      Effect.catch(() => Effect.void),
      Effect.repeat(Schedule.spaced(interval)),
      Effect.delay(interval),
    ),
  );
  coordinators.set(id, coordinator);
}
