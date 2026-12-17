import type { SessionInfo } from "@opencode/client";
import type { Context } from "@opencode/plugin/promise/plugin";
import { Effect } from "effect";
import { isDeepStrictEqual } from "node:util";
import { locked } from "../runtime/locks.js";
import { ownService, type OwnServiceClient } from "../runtime/own-service.js";
import { diagnosticReason } from "../runtime/problems";
import { applyOps, applyOpsEach, WorkError } from "./ops.js";
import { sameRef } from "./refs.js";
import { readWork, WORK_KEY, type WorkOp, type WorkRecord } from "./shared.js";
import { watchIndex } from "./watch-index.js";

export type WorkSession = Pick<SessionInfo, "id" | "metadata">;

export interface WorkWrite {
  /** The record before the write (a fresh rev 0 record when there was none). */
  before: WorkRecord;
  /** The record written. */
  after: WorkRecord;
  /** The session as read under the shared lock, before the update. */
  session: SessionInfo;
  /** For a write that goes on past a refused op: each op's refusal, undefined when it applied. */
  refused?: (WorkError | undefined)[];
}

export type WorkStorage = Context["storage"];

function failedWatchIndex(error: unknown) {
  Effect.runSync(
    Effect.logWarning({ code: "work.watch_index_failed", reason: diagnosticReason(error) }),
  );
}

/**
 * Sets the index entries for every link whose watch is added or changed by this write. Runs BEFORE
 * the metadata write and deliberately throws: a failed set (including the host limit) fails the
 * tool with nothing written. The index never holds less than the records ask for; the poller only
 * trims entries, it never adds a missing one.
 */
export async function reserveWatchEntries(
  storage: WorkStorage,
  sessionID: string,
  before: WorkRecord,
  after: WorkRecord,
): Promise<void> {
  const index = watchIndex({ storage });
  for (const current of after.links) {
    if (!current.watch || current.watch.length === 0) continue;
    const previous = before.links.find((link) => sameRef(link.ref, current.ref));
    if (
      previous &&
      previous.kind === current.kind &&
      isDeepStrictEqual(previous.watch ?? [], current.watch)
    )
      continue;
    await index.set({
      sessionID,
      ref: current.ref,
      kind: current.kind,
      events: [...current.watch],
      since: Date.now(),
    });
  }
}

/**
 * Removes the index entries for every watched link removed or cleared by this write, including the
 * nested links an unlink removed. Runs AFTER the metadata write; a failed removal is logged and left
 * for the poller's next reconcile, which trims a stale entry.
 */
export async function removeWatchEntries(
  storage: WorkStorage,
  sessionID: string,
  before: WorkRecord,
  after: WorkRecord,
): Promise<void> {
  const index = watchIndex({ storage });
  for (const previous of before.links) {
    if (!previous.watch || previous.watch.length === 0) continue;
    const current = after.links.find((link) => sameRef(link.ref, previous.ref));
    if (current?.watch && current.watch.length > 0) continue;
    try {
      await index.remove(sessionID, previous.ref);
    } catch (error) {
      failedWatchIndex(error);
    }
  }
}

export { WorkError };

/** The session's own record, or a fresh empty one when the session has none or a copy's. */
export function currentWork(session: WorkSession): WorkRecord {
  return readWork(session) ?? { v: 1, sessionID: session.id, rev: 0, links: [], needs: [] };
}

/** The next record for `ops`, without writing. Throws WorkError. */
export function nextWorkRecord(session: WorkSession, ops: readonly WorkOp[]): WorkRecord {
  return applyOps(currentWork(session), ops);
}

/** The work key merged over the session's metadata; every other key is kept as read. */
export function workMetadata(
  session: Pick<SessionInfo, "metadata">,
  record: WorkRecord,
): NonNullable<SessionInfo["metadata"]> {
  // WorkRecord is plain JSON; the client types metadata values structurally.
  return {
    ...session.metadata,
    [WORK_KEY]: record as unknown as NonNullable<SessionInfo["metadata"]>[string],
  };
}

export async function writeSessionWork(
  client: OwnServiceClient,
  session: SessionInfo,
  ops: readonly WorkOp[],
  signal: AbortSignal,
  storage?: WorkStorage,
  tolerant = false,
): Promise<WorkWrite> {
  const before = currentWork(session);
  const { record: after, refused } = tolerant
    ? applyOpsEach(before, ops)
    : { record: applyOps(before, ops), refused: undefined };
  // A no-op (unknown resolve, unlinked ref, identical re-link) writes nothing and creates no record.
  if (isDeepStrictEqual(after.links, before.links) && isDeepStrictEqual(after.needs, before.needs))
    return { before, after: before, session, ...(refused ? { refused } : {}) };
  // Sets go first: a refusal (work_limit) or other failure propagates with no record written.
  if (storage) await reserveWatchEntries(storage, session.id, before, after);
  await client.session.update(
    { sessionID: session.id, metadata: workMetadata(session, after) },
    { signal },
  );
  if (storage) {
    try {
      await removeWatchEntries(storage, session.id, before, after);
    } catch (error) {
      failedWatchIndex(error);
    }
  }
  return { before, after, session, ...(refused ? { refused } : {}) };
}

/**
 * The single writer for work records. Serialized with annotation writes through the annotations
 * session lock, reads the session through ownService(), applies the ops and updates metadata with
 * only the work key replaced (every other key, including "opencode-improved", stays byte for byte).
 */
export async function applyWorkOpsTracked(
  sessionID: string,
  ops: WorkOp[],
  signal?: AbortSignal,
  storage?: WorkStorage,
  /** Go on past a refused op, which is reported in `refused`, instead of failing the whole write. */
  tolerant = false,
): Promise<WorkWrite> {
  return locked(
    `annotations:${sessionID}`,
    async (current) => {
      const client = await ownService();
      const active = signal ?? current;
      const session = await client.session.get({ sessionID }, { signal: active });
      return writeSessionWork(client, session, ops, active, storage, tolerant);
    },
    signal,
  );
}

/** Applies `ops` through the shared writer and returns the written record. */
export async function applyWorkOps(
  sessionID: string,
  ops: WorkOp[],
  signal?: AbortSignal,
  storage?: WorkStorage,
): Promise<WorkRecord> {
  return (await applyWorkOpsTracked(sessionID, ops, signal, storage)).after;
}
