import type { SessionInfo } from "@opencode/client";
import { ownService } from "./service.js";
import { subtree, SubtreeLimitError } from "./ancestry.js";
import type { OwnServiceClient } from "../runtime/own-service.js";
import { locked, tryLocked } from "../runtime/locks.js";
import { edges, type Edge } from "./state.js";
import { withAdmissions } from "./admission.js";
import { ArchiveError } from "./archive-error.js";
import {
  inspectArchiveSessions,
  selectArchivePolicy,
  assertAutomaticEligibility,
  archiveRecovery,
  assertTreeArchiveSafe,
  findSession,
  type ArchiveInput,
} from "./archive-inspection.js";
import { commitArchive } from "./archive-commit.js";

async function removedChildren({
  client,
  sessions,
  removedRootID,
  recorded,
  signal,
}: {
  client: OwnServiceClient;
  sessions: SessionInfo[];
  removedRootID: string | undefined;
  recorded: Edge[];
  signal: AbortSignal;
}) {
  const removedSessionIDs = removedRootID === undefined ? [] : [removedRootID];
  const localIDs = new Set([...sessions.map((session) => session.id), ...removedSessionIDs]);
  const children = new Map<string, string[]>();
  for (const edge of recorded) {
    const ids = children.get(edge.parentSessionID) ?? [];
    ids.push(edge.sessionID);
    children.set(edge.parentSessionID, ids);
  }
  // Retain deleted local descendants for terminal cleanup.
  for (const parentID of localIDs)
    for (const childID of children.get(parentID) ?? []) {
      if (localIDs.has(childID) || (await findSession(client, childID, signal))) continue;
      localIDs.add(childID);
      removedSessionIDs.push(childID);
    }
  return removedSessionIDs.sort();
}

async function archiveLock<T>(input: ArchiveInput, name: string, run: () => Promise<T>) {
  if (input.mode !== "automatic") return locked(name, run, input.signal);
  // A busy child must not stall the process-wide sweep's independent children.
  const acquired = await tryLocked(name, run, input.signal);
  if (acquired === undefined) throw new ArchiveError("automatic_archive_held");
  return acquired.value;
}

export async function archive(input: ArchiveInput): ReturnType<typeof archiveTree> {
  if (input.expectedTreeRevision === undefined) return archiveTree(input);
  const sessionID = "target" in input ? input.target.id : input.removedSessionID;
  const admissionIDs = [sessionID, ...(await archiveSubtree(input)).map((session) => session.id)];
  const ids = admissionIDs.toSorted();
  async function acquire(index: number): ReturnType<typeof archiveTree> {
    const id = ids[index];
    if (id !== undefined)
      return archiveLock(input, `archive/session/${id}`, () => acquire(index + 1));
    const target = await findSession(await ownService(input.signal), sessionID, input.signal);
    const context = {
      ctx: input.ctx,
      expectedTreeRevision: input.expectedTreeRevision,
      signal: input.signal,
      mode: input.mode,
      automaticSessionIDs: input.automaticSessionIDs,
      scope: input.scope,
    };
    if (target) return archiveTree({ ...context, target });
    if ("removedSessionID" in input) return archiveTree(input);
    throw new ArchiveError(
      "stale_revision",
      "The descendant tree changed; inspect it again before archive",
    );
  }
  if (input.mode !== "automatic")
    return withAdmissions(admissionIDs, () => acquire(0), input.signal);
  async function admit(index: number): ReturnType<typeof archiveTree> {
    const id = admissionIDs[index];
    if (id === undefined) return acquire(0);
    return archiveLock(input, `delegation/admission/${id}`, () => admit(index + 1));
  }
  return admit(0);
}

async function archiveSubtree(input: ArchiveInput, signal = input.signal) {
  const sessionID = "target" in input ? input.target.id : input.removedSessionID;
  const manifest = input.mode === "automatic" ? input.automaticSessionIDs : undefined;
  if (manifest && (!manifest.includes(sessionID) || new Set(manifest).size !== manifest.length))
    throw new ArchiveError("automatic_archive_held");
  let sessions: SessionInfo[];
  try {
    // subtree returns descendants, but its limit includes the root and archived
    // intermediates. Reject growth before spending any pending-state RPC budget.
    sessions = await subtree(sessionID, signal, manifest?.length);
  } catch (error) {
    if (input.mode === "automatic" && error instanceof SubtreeLimitError)
      throw new ArchiveError("automatic_archive_held");
    throw error;
  }
  if (manifest) {
    const current = new Set([sessionID, ...sessions.map((session) => session.id)]);
    if (current.size !== manifest.length || manifest.some((id) => !current.has(id)))
      throw new ArchiveError("automatic_archive_held");
  }
  return sessions;
}

async function archiveTree(input: ArchiveInput) {
  const {
    ctx,
    expectedTreeRevision,
    signal = new AbortController().signal,
    mode,
    scope = "tree",
  } = input;
  const target = "target" in input ? input.target : undefined;
  const sessionID = "target" in input ? input.target.id : input.removedSessionID;
  const client = await ownService(signal);
  const sessions = await archiveSubtree(input, signal);
  if (target) sessions.unshift(target);
  const recorded = await edges(ctx);
  const removedSessionIDs = await removedChildren({
    client,
    sessions,
    recorded,
    signal,
    removedRootID: target ? undefined : sessionID,
  });
  const inspectedSessions = await inspectArchiveSessions(ctx, client, sessions, mode, signal);
  inspectedSessions.sort((a, b) => a.session.id.localeCompare(b.session.id));
  const policy = selectArchivePolicy(recorded);
  if (mode === "automatic") assertAutomaticEligibility(ctx, inspectedSessions, policy);
  const recovery = archiveRecovery(inspectedSessions, scope);
  const inspection = { sessions: inspectedSessions, removedSessionIDs, scope, recovery };
  const revision = new Bun.CryptoHasher("sha256").update(JSON.stringify(inspection)).digest("hex");
  if (expectedTreeRevision === undefined)
    return { status: "confirmation-required" as const, expectedTreeRevision: revision, inspection };
  if (expectedTreeRevision !== revision)
    throw new ArchiveError(
      "stale_revision",
      "The descendant tree changed; inspect it again before archive",
    );
  if (scope === "tree") assertTreeArchiveSafe(inspection);
  signal.throwIfAborted();
  return commitArchive({
    ctx,
    client,
    sessions,
    removedSessionIDs,
    mode,
  });
}
