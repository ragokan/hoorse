import { deliverAttention } from "./attention.js";
import { retireAttention, retryPendingAnswerCleanup } from "./attention-notices.js";
import type { Context } from "@opencode/plugin/promise/plugin";
import type { Edge } from "./state.js";
import { ownService } from "./service.js";
import { createObservation, runtime, type Observation, type Watcher } from "./runtime.js";
import { missingSession } from "./native-errors.js";
import { deleteInboxRow } from "./attention-inbox.js";
import { object, recordOrEmpty } from "./values.js";
import { edges, hostID, withEdgePolicy } from "./state.js";
import { Effect, Fiber, Queue } from "effect";
import { scopedPromise } from "../runtime/promise";
import { problemTransition, type DiagnosticStage } from "../runtime/diagnostics";
import { sharedFailure } from "./event-streams.js";

/** Archive owns the parents' archive/session locks. Never join a watcher waiting for one. */
export async function retireInputNotices(ctx: Context, sessionIDs: string[], signal: AbortSignal) {
  const parents = new Set(sessionIDs);
  const notices = new Set<string>();
  for (const noticeID of await retireAttention(ctx, parents, signal)) notices.add(noticeID);
  const client = await ownService(signal);
  for (const sessionID of parents) {
    const pending =
      (await client.session.inbox.list({ sessionID }, { signal }).catch(missingSession)) ?? [];
    for (const item of pending) {
      if (item.type !== "synthetic" || !notices.has(item.id)) continue;
      await deleteInboxRow(client, sessionID, item.id, signal);
    }
  }
}

export async function watch(
  ctx: Context,
  edge: Edge,
  read: (signal: AbortSignal) => Promise<Record<string, unknown>>,
  subscribe: (signal: AbortSignal) => AsyncIterable<unknown>,
  registrationSignal?: AbortSignal,
) {
  assertRegistration(registrationSignal);
  const localID = await hostID(ctx);
  return withEdgePolicy(
    ctx,
    edge,
    localID,
    async () => {
      assertRegistration(registrationSignal);
      for (const previous of await edges(ctx)) {
        if (
          previous.operationID === edge.operationID ||
          previous.parentSessionID !== edge.parentSessionID ||
          previous.sessionID !== edge.sessionID
        )
          continue;
        for (const fiber of runtime.watchers.get(previous.operationID)?.fibers ?? [])
          await Effect.runPromise(Fiber.interrupt(fiber));
      }
      if (
        (await (await ownService()).session.get({ sessionID: edge.parentSessionID })).time
          .archived !== undefined
      )
        return undefined;
      assertRegistration(registrationSignal);
      const existing = runtime.watchers.get(edge.operationID)?.observation;
      if (existing && !existing.closed) {
        if (existing.latest?.status === "unknown") existing.invalidate();
        return existing;
      }
      const changed = Effect.runSync(Queue.sliding<void>(1));
      const observation = createObservation(edge.sessionID, () => invalidate());
      const watcher: Watcher = {
        observation,
        connected: false,
        fibers: [],
      };
      let revision = 0;
      let settlementFollowup = false;
      let settlementRevision = 0;
      let settled = false;
      const invalidate = () => {
        revision++;
        Queue.offerUnsafe(changed, undefined);
      };
      const fields = { sessionID: edge.sessionID, operationID: edge.operationID };
      const eventHealth = problemTransition(() => ctx, {
        code: "delegation.local_events",
        message: "Local delegation event stream unavailable",
        fields,
      });
      const snapshotHealth = problemTransition(() => ctx, {
        code: "delegation.local_snapshot",
        message: "OpenCode could not read a delegated session. Observation retries automatically",
        fields,
        graceMs: 60_000,
      });
      const events = Effect.gen(function* () {
        let failures = 0;
        for (;;) {
          const started = performance.now();
          yield* scopedPromise(async (signal) => {
            try {
              for await (const event of subscribe(signal)) {
                signal.throwIfAborted();
                const type = object(event).type;
                if (type === "server.connected" || type === "location.shutdown") {
                  watcher.connected = true;
                  observation.generation++;
                  observation.invalidate();
                  await eventHealth.recovered();
                } else if (watcher.connected && relevantEvent(event, observation)) {
                  if (typeof type === "string" && /\.(replied|cancelled)$/.test(type)) {
                    settlementFollowup = true;
                    settlementRevision++;
                  }
                  invalidate();
                }
              }
              if (!signal.aborted) await eventHealth.failed("events", undefined, "stream_ended");
            } catch (error) {
              if (signal.aborted) throw error;
              // A shared stream records its failure once for every watcher it served.
              if (!sharedFailure(error)) await eventHealth.failed("events", error);
              // Native events are volatile: no replay or stale connected snapshot after loss.
            } finally {
              const wasConnected = watcher.connected;
              watcher.connected = false;
              if (!settled && (wasConnected || signal.aborted)) {
                observation.generation++;
                observation.invalidate();
              }
            }
          });
          if (performance.now() - started >= 30_000) failures = 0;
          failures = Math.min(failures + 1, 8);
          yield* Effect.sleep(retryDelay(failures));
        }
      });
      const snapshots = Effect.gen(function* () {
        let failures = 0;
        let retrying = false;
        for (;;) {
          if (!retrying) yield* Queue.take(changed);
          retrying = false;
          if (!watcher.connected) continue;
          const generation = observation.generation;
          const before = revision;
          const settledBefore = settlementRevision;
          const followup = settlementFollowup;
          settlementFollowup = false;
          const terminal = yield* scopedPromise(async (signal) => {
            let stage: DiagnosticStage = "delivery";
            try {
              await retryPendingAnswerCleanup(ctx, edge.parentSessionID, signal);
              stage = "authoritative_read";
              const snapshot = normalizeSnapshot(await read(signal));
              signal.throwIfAborted();
              if (generation !== observation.generation) return false;
              // Learn a successful native catalog even if unrelated initial events made this
              // read dirty. Nonterminal views can publish and coalesce a follow-up, not starve.
              observation.trackSessions(snapshot);
              const current = () =>
                generation === observation.generation &&
                settledBefore === settlementRevision &&
                (snapshot.terminal !== true || before === revision);
              if (!current()) return false;
              if (followup) {
                // Native reply/cancel events precede their cache update. One coalesced reread
                // after the event turn avoids retaining the just-settled form or permission.
                invalidate();
                return false;
              }
              const unknown = snapshotUnknown(snapshot);
              if (unknown) await snapshotHealth.failed(stage, undefined, "snapshot_unknown");
              stage = "delivery";
              await deliverAttention(ctx, edge, snapshot, signal, current);
              if (!current()) return false;
              if (!unknown) await snapshotHealth.recovered();
              if (!current()) return false;
              if (!(await persistResult(ctx, edge, snapshot, current))) return false;
              settled = snapshot.terminal === true;
              observation.publish(snapshot);
              failures = unknown ? Math.min(failures + 1, 8) : 0;
              return snapshot.terminal === true;
            } catch (error) {
              if (signal.aborted) throw error;
              await snapshotHealth.failed(stage, error);
              observation.publish({ status: "unknown", terminal: false });
              if (failures === 0)
                await ctx.storage.set(`delegation/result/${edge.operationID}`, {
                  status: "unknown",
                  observedAt: Date.now(),
                });
              failures = Math.min(failures + 1, 8);
            }
            return false;
          });
          if (terminal) return;
          // Unrelated live events must not bypass a failed authoritative read's backoff.
          if (failures > 0) {
            yield* Effect.sleep(retryDelay(failures));
            retrying = true;
          }
        }
      });
      // Joining an old source can outlive caller cancellation. Admission is committed here,
      // with no await between this final check and installing both process-owned workers.
      assertRegistration(registrationSignal);
      runtime.watchers.set(edge.operationID, watcher);
      // Track both workers: raceFirst discards an interrupted loser's cleanup failure.
      const stream = runtime.owner.fork(events);
      const snapshot = runtime.owner.fork(
        snapshots.pipe(
          Effect.ensuring(Fiber.interrupt(stream)),
          Effect.ensuring(
            Effect.sync(() => {
              watcher.connected = false;
              observation.finish();
              if (runtime.watchers.get(edge.operationID) === watcher)
                runtime.watchers.delete(edge.operationID);
            }),
          ),
        ),
      );
      watcher.fibers.push(snapshot, stream);
      return observation;
    },
    registrationSignal,
  );
}

/** Records what the read saw; false when the observation moved on and the read is stale. */
async function persistResult(
  ctx: Context,
  edge: Edge,
  snapshot: Record<string, unknown>,
  current: () => boolean,
) {
  const key = `delegation/result/${edge.operationID}`;
  await ctx.storage.set(key, {
    status: snapshot.terminal === true ? "completed" : "pending",
    observedAt: Date.now(),
  });
  if (current()) return true;
  if (snapshot.terminal === true)
    await ctx.storage.set(key, { status: "pending", observedAt: Date.now() });
  return false;
}

function assertRegistration(signal?: AbortSignal) {
  signal?.throwIfAborted();
  if (runtime.owner.closed) throw new Error("Delegation service is shut down");
}

function normalizeSnapshot(snapshot: Record<string, unknown>) {
  // Input detail is a separate read. It cannot revoke the caller's certified settlement proof.
  return snapshot.terminal !== true && snapshot.attentionComplete === false
    ? {
        ...snapshot,
        status: snapshot.status === "running" ? "running" : "unknown",
        terminal: false,
      }
    : snapshot;
}

function snapshotUnknown(snapshot: Record<string, unknown>) {
  return (
    snapshot.terminal !== true &&
    (snapshot.status === "unknown" || snapshot.attentionComplete === false)
  );
}

/** Events carry no authority: only their IDs invalidate a local snapshot. */
function relevantEvent(value: unknown, observation: Observation) {
  const event = object(value);
  if (typeof event.type !== "string") return false;
  const data = object(event.data);
  const form = recordOrEmpty(data.form);
  const sessionID = typeof data.sessionID === "string" ? data.sessionID : form.sessionID;
  // The live catalog drops archived descendants. Unarchive has no parentID, so even an
  // unknown session must invalidate: only the next authorized snapshot can prove membership.
  if (event.type === "session.unarchived") return true;
  if (event.type === "session.created" || event.type === "session.forked") {
    if (typeof data.parentID === "string" && observation.sessionIDs.has(data.parentID)) {
      if (typeof sessionID === "string" && sessionID.length <= 128)
        observation.sessionIDs.add(sessionID);
      return true;
    }
  }
  // Before the first catalog read, coalesce all subscribed events to avoid an ancestry race.
  return (
    !observation.nativeTreeKnown ||
    (typeof sessionID === "string" && observation.sessionIDs.has(sessionID))
  );
}

function retryDelay(failures: number) {
  return Math.min(30_000, 250 * 2 ** (failures - 1));
}
