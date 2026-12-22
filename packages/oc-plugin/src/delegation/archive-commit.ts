import type { SessionInfo } from "@opencode/client";
import type { Plugin } from "@opencode/plugin";
import { ownService, type OwnServiceClient } from "../runtime/own-service.js";
import { retireInputNotices } from "./wake.js";
import { ArchiveError, type ArchiveProgress } from "./archive-error.js";
import { revalidateAutomaticArchive, type ArchiveInput } from "./archive-inspection.js";
import { settleStaleBusy } from "./settle-busy.js";

// Sessions a manual archive is stopping. Every Location's plugin copy shares it: the archive runs in
// one, a held session's run in its own. In memory, so a restart cannot leave a session held.
const stoppingKey = Symbol.for("opencode-improved.delegation.archive-stopping.v1");
const globals = globalThis as typeof globalThis & { [stoppingKey]?: Set<string> };
const stopping = (globals[stoppingKey] ??= new Set());

/** A run that starts in a session being archived ends at its first step, before any model call. */
export async function registerArchiveHold(ctx: Plugin.Context) {
  await ctx.session.hook("experimental.step", async ({ sessionID, first }) => {
    if (!first || !stopping.has(sessionID)) return;
    await (await ownService()).session.interrupt({ sessionID, resume: false });
  });
}

interface CommitInput {
  ctx: Plugin.Context;
  client: OwnServiceClient;
  sessions: SessionInfo[];
  removedSessionIDs: string[];
  mode: ArchiveInput["mode"];
}
export async function commitArchive({
  ctx,
  client,
  sessions,
  removedSessionIDs,
  mode,
}: CommitInput) {
  // Confirmation admits the commit. Closing the caller must not strand its cleanup.
  const commitSignal = AbortSignal.timeout(600_000);
  const confirmedSessionIDs = new Set<string>();
  try {
    await commitLocalArchive(
      { ctx, client, sessions, removedSessionIDs, mode },
      commitSignal,
      confirmedSessionIDs,
    );
    return {
      status: "archived" as const,
      sessionIDs: [...new Set([...sessions.map((session) => session.id), ...removedSessionIDs])],
    };
  } catch (error) {
    const progress: ArchiveProgress = {
      confirmedSessionIDs: [...confirmedSessionIDs],
      unconfirmedSessionIDs: sessions
        .map((session) => session.id)
        .filter((id) => !confirmedSessionIDs.has(id)),
    };
    throw archiveCommitError(progress, error);
  }
}

function archiveCommitError(progress: ArchiveProgress, cause: unknown) {
  if (
    cause instanceof ArchiveError &&
    cause.code === "automatic_archive_held" &&
    progress.confirmedSessionIDs.length === 0
  )
    return cause;
  const incomplete = progress.unconfirmedSessionIDs.length;
  let message = "The chats were archived or already removed, but the archive could not finish. ";
  if (incomplete) {
    const count = progress.confirmedSessionIDs.length;
    message = "Archive results are unconfirmed. ";
    if (count)
      message = `${count} ${count === 1 ? "chat was" : "chats were"} confirmed archived. Other archive results are unconfirmed. `;
  }
  return new ArchiveError(
    incomplete ? "archive_incomplete" : "archive_finalization_failed",
    message + "Inspect the tree again before retrying.",
    progress,
  );
}

async function commitLocalArchive(
  {
    ctx,
    client,
    sessions,
    removedSessionIDs,
    mode,
  }: Pick<CommitInput, "ctx" | "client" | "sessions" | "removedSessionIDs" | "mode">,
  signal: AbortSignal,
  confirmedSessionIDs: Set<string>,
) {
  const localIDs = new Set([...sessions.map((session) => session.id), ...removedSessionIDs]);
  // Refresh the tree after confirmation reads, before mutating any member.
  if (mode === "automatic") await revalidateAutomaticArchive(ctx, client, sessions, signal);
  else await retireInputNotices(ctx, [...localIDs], signal);
  // Cancelling a job, or interrupting a child, wakes a session of the tree. Hold those runs.
  const held = mode === "automatic" ? [] : sessions.map((session) => session.id);
  for (const id of held) stopping.add(id);
  try {
    await archiveSessions({ ctx, client, sessions, mode, signal, confirmedSessionIDs });
  } finally {
    for (const id of held) stopping.delete(id);
  }
  if (mode === "automatic" && removedSessionIDs.length)
    await retireInputNotices(ctx, removedSessionIDs, signal);
}

async function archiveSessions({
  ctx,
  client,
  sessions,
  mode,
  signal,
  confirmedSessionIDs,
}: Pick<CommitInput, "ctx" | "client" | "sessions" | "mode"> & {
  signal: AbortSignal;
  confirmedSessionIDs: Set<string>;
}) {
  for (const session of sessions.toReversed()) {
    signal.throwIfAborted();
    const automaticKey = `delegation/automatic-archive/${session.id}`;
    if (mode === "automatic") {
      // A later member may resume while an earlier member's native/storage write
      // is awaited. Do not even retire that member's notices from a stale snapshot.
      await revalidateAutomaticArchive(ctx, client, [session], signal);
      await retireInputNotices(ctx, [session.id], signal);
      await revalidateAutomaticArchive(ctx, client, [session], signal);
      // Eligible automatic targets are already idle: interrupting adds a needless
      // await and could cancel newly admitted work. Native has no conditional
      // archive in 2.2.7; the final read/write gap still is not atomic.
    } else {
      await ctx.storage.remove(automaticKey);
      await cancelJobs(client, session.id, signal);
      const { interrupted } = await client.session.interrupt(
        { sessionID: session.id, resume: false },
        { signal },
      );
      // The run that just stopped may have started another job on its way out.
      await cancelJobs(client, session.id, signal);
      // A run that was stopping settles itself; only a turn nothing runs needs settling.
      if (!interrupted) await settleStaleBusy(ctx, client, session, signal);
    }
    await client.session.update({ sessionID: session.id, archived: true }, { signal });
    // A later marker/finalization failure must not erase this acknowledged native write.
    confirmedSessionIDs.add(session.id);
    if (mode === "automatic" && session.time.archived === undefined) {
      const archivedAt = (await client.session.get({ sessionID: session.id }, { signal })).time
        .archived;
      if (archivedAt === undefined) throw new ArchiveError("unknown");
      await ctx.storage.set(automaticKey, archivedAt);
    }
  }
  if (mode !== "automatic")
    await stopExecutionsBehindArchive(
      client,
      sessions.map((session) => session.id),
      signal,
    );
}

/** OpenCode leaves an archived session's background jobs running, and one that ends wakes it. */
async function cancelJobs(client: OwnServiceClient, sessionID: string, signal: AbortSignal) {
  for (const job of await client.experimental.job.list({ sessionID }, { signal }))
    if (job.status === "running") await client.experimental.job.cancel({ id: job.id }, { signal });
}

/**
 * Interrupting a running child makes native wake its parent with a cancellation notice, archived
 * or not, and that wake can start after the parent's own interrupt. Once the archive is written,
 * stop whatever ran behind it so no archived session stays marked running. Best effort: the
 * archive is already committed, and a failed read here must not turn it into a failure.
 */
async function stopExecutionsBehindArchive(
  client: OwnServiceClient,
  sessionIDs: string[],
  signal: AbortSignal,
) {
  try {
    for (let round = 0; round < 3; round++) {
      const active = await client.session.active({ signal });
      const running = sessionIDs.filter((id) => active[id] !== undefined);
      if (running.length === 0) return;
      for (const id of running)
        await client.session.interrupt({ sessionID: id, resume: false }, { signal });
    }
  } catch {
    signal.throwIfAborted();
  }
}
