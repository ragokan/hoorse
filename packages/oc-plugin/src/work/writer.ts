import type { SessionInfo } from "@opencode/client";
import { isDeepStrictEqual } from "node:util";
import { locked } from "../runtime/locks.js";
import { ownService, type OwnServiceClient } from "../runtime/own-service.js";
import { applyOps, WorkError } from "./ops.js";
import { readWork, WORK_KEY, type WorkOp, type WorkRecord } from "./shared.js";

export type WorkSession = Pick<SessionInfo, "id" | "metadata">;

export interface WorkWrite {
  /** The record before the write (a fresh rev 0 record when there was none). */
  before: WorkRecord;
  /** The record written. */
  after: WorkRecord;
  /** The session as read under the shared lock, before the update. */
  session: SessionInfo;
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

async function writeSessionWork(
  client: OwnServiceClient,
  session: SessionInfo,
  ops: readonly WorkOp[],
  signal: AbortSignal,
): Promise<WorkWrite> {
  const before = currentWork(session);
  const after = applyOps(before, ops);
  // A no-op (unknown resolve, unlinked ref, identical re-link) writes nothing and creates no record.
  if (isDeepStrictEqual(after.links, before.links) && isDeepStrictEqual(after.needs, before.needs))
    return { before, after: before, session };
  await client.session.update(
    { sessionID: session.id, metadata: workMetadata(session, after) },
    { signal },
  );
  return { before, after, session };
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
): Promise<WorkWrite> {
  return locked(
    `annotations:${sessionID}`,
    async (current) => {
      const client = await ownService();
      const active = signal ?? current;
      const session = await client.session.get({ sessionID }, { signal: active });
      return writeSessionWork(client, session, ops, active);
    },
    signal,
  );
}

/** Applies `ops` through the shared writer and returns the written record. */
export async function applyWorkOps(
  sessionID: string,
  ops: WorkOp[],
  signal?: AbortSignal,
): Promise<WorkRecord> {
  return (await applyWorkOpsTracked(sessionID, ops, signal)).after;
}
