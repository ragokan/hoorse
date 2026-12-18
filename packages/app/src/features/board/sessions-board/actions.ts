// The Sessions board's actions (PLAN-v2 §1.4): open a session, Mark done (resolve its open needs), link an item to it,
// archive one session or every merged one with Undo.
import { navigate } from "../../../app";
import { errorMessage, type Core, type HostStore } from "../../../core";
import { confirmDialog, toast } from "../../../ui";
import type { LinkKind } from "@hoorse/protocol/work";
import { inspectionArchiveQuestion } from "../../history/logic/archive-question";
import { showArchiveToast } from "../../history/archive-undo";
import { boardApi, boardFailure } from "../api";
import type { SessionInput } from "./model";

export function openSession(session: Pick<SessionInput, "hostId" | "sessionId">): void {
  navigate({ kind: "session", hostId: session.hostId, sessionId: session.sessionId });
}

export function openItemOnBoard(ref: string): void {
  navigate({ kind: "board", view: "sessions", item: ref });
}

/** Mark done: resolves the session's open needs (the Work card's own `annotations.apply` call). */
export async function markDone(core: Core, session: SessionInput): Promise<void> {
  const host = core.host(session.hostId);
  if (!host || session.needs.length === 0) return;
  try {
    await host.api.rpc("annotations.apply", { sessionID: session.sessionId, ops: session.needs.map((need) => ({ op: "needs.resolve", id: need.id })) });
  } catch (error) {
    toast.error(`Couldn't mark it done: ${errorMessage(error)}`);
  }
}

/** Links an item in the session's Work card (`board.link` on the session's own host, where its record lives). */
export async function linkItem(core: Core, session: Pick<SessionInput, "hostId" | "sessionId">, item: { ref: string; kind: LinkKind; title: string }): Promise<boolean> {
  const host = core.host(session.hostId);
  if (!host) return false;
  try {
    await boardApi(host).link({ sessionID: session.sessionId, ref: item.ref, kind: item.kind, title: item.title });
    return true;
  } catch (error) {
    const failure = boardFailure(error);
    toast.error(failure.kind === "outdated" ? "Update this host to link items" : `Couldn't link ${item.ref}: ${failure.message}`);
    return false;
  }
}

async function archiveOne(host: HostStore, sessionId: string): Promise<boolean> {
  return host.archiveBranch(sessionId, async (inspection) => {
    const question = inspectionArchiveQuestion(inspection);
    return question ? confirmDialog(question) : true;
  });
}

/** Archive, with the Archived toast's Undo. */
export async function archiveSession(core: Core, session: Pick<SessionInput, "hostId" | "sessionId">): Promise<void> {
  const host = core.host(session.hostId);
  if (!host) return;
  try {
    if (await archiveOne(host, session.sessionId)) showArchiveToast(host, [session.sessionId]);
  } catch (error) {
    toast.error(`Couldn't archive: ${errorMessage(error)}`);
  }
}

/** Archive all N: asks once, archives each in turn, and shows one Archived toast per host. */
export async function archiveAll(core: Core, sessions: readonly Pick<SessionInput, "hostId" | "sessionId">[]): Promise<void> {
  if (sessions.length === 0) return;
  const count = sessions.length;
  const yes = await confirmDialog({
    title: `Archive ${count} ${count === 1 ? "session" : "sessions"}?`,
    message: "Their pull requests merged and their issues closed. Undo brings them back.",
    confirmLabel: "Archive",
  });
  if (!yes) return;
  const archived = new Map<HostStore, string[]>();
  for (const session of sessions) {
    const host = core.host(session.hostId);
    if (!host) continue;
    try {
      if (await archiveOne(host, session.sessionId)) archived.set(host, [...(archived.get(host) ?? []), session.sessionId]);
    } catch (error) {
      toast.error(`Couldn't archive: ${errorMessage(error)}`);
    }
  }
  for (const [host, ids] of archived) showArchiveToast(host, ids);
}