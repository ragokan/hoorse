import type { SessionInfo } from "@opencode/client";
import type { Plugin } from "@opencode/plugin";
import type { OwnServiceClient } from "../runtime/own-service.js";
import { joined } from "../runtime/promise.js";
import { mapBounded } from "../shared/bounded.js";
import { ArchiveError } from "./archive-error.js";
import { activeWork, working } from "./active-work.js";
import { isNativeError, missingSession } from "./native-errors.js";

export interface ArchiveContext {
  ctx: Plugin.Context;
  expectedTreeRevision?: unknown;
  signal?: AbortSignal;
  scope?: "tree" | "local";
}
export type ArchiveInput = ArchiveContext &
  ({ target: SessionInfo } | { removedSessionID: string });

export async function findSession(
  client: OwnServiceClient,
  sessionID: string,
  signal?: AbortSignal,
) {
  try {
    return await client.session.get({ sessionID }, { signal });
  } catch (error) {
    return missingSession(error);
  }
}

/** Members inspected at once; each has three pending-state reads in flight. */
const ARCHIVE_MEMBERS = 4;

function archiveReadFailure(errors: readonly unknown[], signal: AbortSignal) {
  const unexpected = errors.filter(
    (error) =>
      !signal.aborted ||
      (error !== signal.reason && !(error instanceof Error && error.name === "AbortError")),
  );
  if (unexpected.length > 1) return new AggregateError(unexpected, "Archive reads failed");
  return unexpected.length === 1 ? unexpected[0] : errors[0];
}

export async function inspectArchiveSessions(
  client: OwnServiceClient,
  sessions: SessionInfo[],
  signal: AbortSignal,
) {
  const inspected = await mapBounded(
    sessions,
    ARCHIVE_MEMBERS,
    async (session) => {
      const sessionID = session.id;
      const [forms, permissions, inbox] = await joined(
        [
          archivePendingRead(() => client.session.form.list({ sessionID }, { signal })),
          archivePendingRead(() => client.permission.list({ sessionID }, { signal })),
          archivePendingRead(() => client.session.inbox.list({ sessionID }, { signal })),
        ],
        signal,
      );
      return {
        session,
        forms: forms.items,
        permissions: permissions.items,
        pendingInputVerified: forms.verified && permissions.verified && inbox.verified,
        inbox: inbox.items,
      };
    },
    signal,
    (errors) => archiveReadFailure(errors, signal),
  );
  // Running is executing now or owning a running background job, which native `session.active`
  // does not show. A work set that could not be read completely calls no session idle: the
  // inspection is unknown until it can be read.
  const work = await activeWork(client, signal);
  if (work.unreadable) throw new ArchiveError("unknown");
  return inspected.map((child) =>
    Object.assign(child, { running: working(work, child.session.id) }),
  );
}

async function archivePendingRead<Item>(read: () => Promise<Item[]>) {
  try {
    return { items: await read(), verified: true };
  } catch (error) {
    if (isNativeError(error, "LocationNotFoundError")) return { items: [], verified: false };
    throw error;
  }
}

export interface InspectedArchiveSession {
  session: SessionInfo;
  pendingInputVerified: boolean;
}
export function archiveRecovery(sessions: InspectedArchiveSession[], scope: "tree" | "local") {
  const pendingInputUnknownSessionIDs = sessions
    .filter((item) => !item.pendingInputVerified)
    .map((item) => item.session.id);
  return {
    available: scope === "tree" && pendingInputUnknownSessionIDs.length > 0,
    pendingInputUnknownSessionIDs,
  };
}

export function assertTreeArchiveSafe(inspection: { sessions: InspectedArchiveSession[] }) {
  if (inspection.sessions.some((item) => !item.pendingInputVerified))
    throw new ArchiveError(
      "unknown",
      "The session folder is missing. Review local archive recovery to archive despite the missing folder.",
    );
}
