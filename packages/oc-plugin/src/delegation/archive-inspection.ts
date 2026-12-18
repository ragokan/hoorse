import { isAttentionNotice } from "./attention.js";
import type { SessionInfo } from "@opencode/client";
import type { Plugin } from "@opencode/plugin";
import type { OwnServiceClient } from "../runtime/own-service.js";
import { edges, type Edge } from "./state.js";
import { joined } from "../runtime/promise.js";
import { mapBounded } from "../shared/bounded.js";
import { autoArchiveAfterMs, readyForAutomaticArchive, turnMarker } from "./terminal.js";
import { activeAutomation, automationRunSession } from "./automations.js";
import { hasPendingPoolAdmission, hasPoolRecovery } from "../accounts/claude/auto-resume";
import { ArchiveError } from "./archive-error.js";
import { activeWork, working } from "./active-work.js";
import { isNativeError, missingSession } from "./native-errors.js";

export interface ArchiveContext {
  ctx: Plugin.Context;
  expectedTreeRevision?: unknown;
  signal?: AbortSignal;
  mode?: "automatic";
  /** Private cleanup admission membership, never automatic eligibility evidence. */
  automaticSessionIDs?: readonly string[];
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

function pendingAdmission(ctx: Plugin.Context, session: SessionInfo, edge: Edge | undefined) {
  if (session.time.archived !== undefined) return false;
  const afterMs = autoArchiveAfterMs(ctx.options);
  if (session.time.idle === undefined) return Date.now() < session.time.created + afterMs;
  return (
    edge !== undefined &&
    edge.createdAt > session.time.idle &&
    Date.now() < edge.createdAt + afterMs
  );
}

function automaticRecoveryHold(ctx: Plugin.Context, session: SessionInfo) {
  return session.outcome === "succeeded"
    ? hasPoolRecovery(ctx, session.id)
    : hasPendingPoolAdmission(ctx, session.id);
}

const ARCHIVE_READS = 16;

function archiveReadFailure(errors: readonly unknown[], signal: AbortSignal) {
  const unexpected = errors.filter((error) => {
    if (error instanceof ArchiveError && error.code === "automatic_archive_held") return false;
    return (
      !signal.aborted ||
      (error !== signal.reason && !(error instanceof Error && error.name === "AbortError"))
    );
  });
  if (unexpected.length > 1) return new AggregateError(unexpected, "Archive reads failed");
  return unexpected.length === 1 ? unexpected[0] : errors[0];
}

export async function inspectArchiveSessions(
  ctx: Plugin.Context,
  client: OwnServiceClient,
  sessions: SessionInfo[],
  mode: ArchiveContext["mode"],
  signal: AbortSignal,
  refresh = false,
) {
  const inspected = await mapBounded(
    sessions,
    // Each member can have three pending-state reads and one automation read in flight.
    ARCHIVE_READS / 4,
    async (prior) => {
      const sessionID = prior.id;
      const [forms, permissions, inbox, scheduled] = await joined(
        [
          archivePendingRead(() => client.session.form.list({ sessionID }, { signal })),
          archivePendingRead(() => client.permission.list({ sessionID }, { signal })),
          archivePendingRead(() => client.session.inbox.list({ sessionID }, { signal })),
          mode === "automatic"
            ? activeAutomation(client, sessionID, signal)
            : Promise.resolve(false),
        ],
        signal,
      );
      // Pending-state reads can themselves await a resumed execution. Never reuse
      // its previous terminal outcome/idle window for the final mutation guard.
      const session = refresh ? await findSession(client, sessionID, signal) : prior;
      if (!session) throw new ArchiveError("automatic_archive_held");
      const recovering = mode === "automatic" ? await automaticRecoveryHold(ctx, session) : false;
      return {
        session,
        forms: forms.items,
        permissions: permissions.items,
        pendingInputVerified: forms.verified && permissions.verified && inbox.verified,
        inbox: inbox.items,
        ...(mode === "automatic" ? { scheduled, recovering } : {}),
      };
    },
    signal,
    (errors) => archiveReadFailure(errors, signal),
  );
  // Running is executing now or owning a running background job, which native `session.active`
  // does not show. A work set that could not be read completely calls no session idle: an
  // automatic archive holds and retries, a manual inspection is unknown until it can be read.
  const work = await activeWork(client, signal);
  if (work.unreadable)
    throw new ArchiveError(mode === "automatic" ? "automatic_archive_held" : "unknown");
  // The three reads of a work set bracket nothing a whole new turn cannot fall into: it can start a
  // job and end between two of them, and the session was judged by metadata read before the first.
  // At the commit boundary every session is read again, and any turn since holds the archive.
  if (refresh) await assertNoNewTurn(client, inspected, signal);
  return inspected.map((child) =>
    Object.assign(child, { running: working(work, child.session.id) }),
  );
}

async function assertNoNewTurn(
  client: OwnServiceClient,
  inspected: { session: SessionInfo }[],
  signal: AbortSignal,
) {
  const now = await mapBounded(
    inspected,
    ARCHIVE_READS,
    (child) => findSession(client, child.session.id, signal),
    signal,
    (errors) => archiveReadFailure(errors, signal),
  );
  if (
    now.some(
      (session, index) => !session || turnMarker(session) !== turnMarker(inspected[index]!.session),
    )
  )
    throw new ArchiveError("automatic_archive_held");
}

export function selectArchivePolicy(recorded: Edge[]) {
  return new Map(recorded.map((edge) => [edge.sessionID, edge]));
}

export function assertAutomaticEligibility(
  ctx: Plugin.Context,
  inspected: Awaited<ReturnType<typeof inspectArchiveSessions>>,
  latest: ReturnType<typeof selectArchivePolicy>,
) {
  const afterMs = autoArchiveAfterMs(ctx.options);
  if (
    inspected.some(
      (child) =>
        child.running ||
        (child.session.time.archived === undefined &&
          !readyForAutomaticArchive(child.session, afterMs)) ||
        child.scheduled ||
        child.recovering ||
        child.forms.length ||
        !child.pendingInputVerified ||
        child.permissions.length ||
        child.inbox.some((item) => !isAttentionNotice(item)) ||
        pendingAdmission(ctx, child.session, latest.get(child.session.id)) ||
        (latest.get(child.session.id) === undefined && !automationRunSession(child.session.id)),
    )
  )
    throw new ArchiveError("automatic_archive_held");
}

/** Fresh, uncached commit boundary. */
export async function revalidateAutomaticArchive(
  ctx: Plugin.Context,
  client: OwnServiceClient,
  sessions: SessionInfo[],
  signal: AbortSignal,
) {
  // Admission/archive locks hold this policy stable. Finish the unbounded history
  // scan and selection before the final, uncached native observations.
  const policy = selectArchivePolicy(await edges(ctx));
  const inspected = await inspectArchiveSessions(ctx, client, sessions, "automatic", signal, true);
  assertAutomaticEligibility(ctx, inspected, policy);
  // Other members' native reads may have admitted recovery since this member's
  // snapshot. Read ownership again after all awaits; never use the sweep cache.
  for (const child of inspected)
    if (await automaticRecoveryHold(ctx, child.session))
      throw new ArchiveError("automatic_archive_held");
  signal.throwIfAborted();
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
