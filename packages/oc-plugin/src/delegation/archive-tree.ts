import type { SessionInfo } from "@opencode/client";
import { ownService } from "./service.js";
import { subtree } from "./ancestry.js";
import type { OwnServiceClient } from "../runtime/own-service.js";
import { locked } from "../runtime/locks.js";
import { edges, type Edge } from "./state.js";
import { withAdmissions } from "./admission.js";
import { ArchiveError } from "./archive-error.js";
import {
  inspectArchiveSessions,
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

export async function archive(input: ArchiveInput): ReturnType<typeof archiveTree> {
  if (input.expectedTreeRevision === undefined) return archiveTree(input);
  const { ctx, expectedTreeRevision, signal, scope } = input;
  const sessionID = "target" in input ? input.target.id : input.removedSessionID;
  const admissionIDs = [
    sessionID,
    ...(await subtree(sessionID, signal)).map((session) => session.id),
  ];
  const ids = admissionIDs.toSorted();
  async function acquire(index: number): ReturnType<typeof archiveTree> {
    const id = ids[index];
    if (id !== undefined) return locked(`archive/session/${id}`, () => acquire(index + 1), signal);
    const target = await findSession(await ownService(signal), sessionID, signal);
    if (target) return archiveTree({ ctx, expectedTreeRevision, signal, scope, target });
    if ("removedSessionID" in input) return archiveTree(input);
    throw new ArchiveError(
      "stale_revision",
      "The descendant tree changed; inspect it again before archive",
    );
  }
  return withAdmissions(admissionIDs, () => acquire(0), signal);
}

async function archiveTree(input: ArchiveInput) {
  const {
    ctx,
    expectedTreeRevision,
    signal = new AbortController().signal,
    scope = "tree",
  } = input;
  const target = "target" in input ? input.target : undefined;
  const sessionID = "target" in input ? input.target.id : input.removedSessionID;
  const client = await ownService(signal);
  const sessions = await subtree(sessionID, signal);
  if (target) sessions.unshift(target);
  const removedSessionIDs = await removedChildren({
    client,
    sessions,
    recorded: await edges(ctx),
    signal,
    removedRootID: target ? undefined : sessionID,
  });
  const inspectedSessions = await inspectArchiveSessions(client, sessions, signal);
  inspectedSessions.sort((a, b) => a.session.id.localeCompare(b.session.id));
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
  return commitArchive({ ctx, client, sessions, removedSessionIDs });
}
