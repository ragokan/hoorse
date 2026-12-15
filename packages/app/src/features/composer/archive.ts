// Archiving from the composer: a subagent from the subagents pill, or this agent (/exit, /clear).
// Archiving the finished subagents: inspect each finished child, one question for all of them, archive them one by
// one with progress, count failures.
import type { HostStore } from "../../core";
import { confirmDialog, type ConfirmDialogInput, toast } from "../../ui";
import { showArchiveToast } from "../history/archive-undo";
import {
  archiveSessionFacts,
  buildArchiveQuestion,
  buildLocalArchiveQuestion,
  type ArchiveInspectionLike,
  type ArchiveQuestionFacts,
  type InspectedSession,
} from "../history/logic/archive-question";
import { composerErrorMessage } from "./error-message";

export type ArchiveFinishedStatus =
  | { kind: "idle" }
  | { kind: "archiving"; completedCount: number; totalCount: number }
  | { kind: "failed"; failedCount: number; totalCount: number };

/** Inspects a session's archive: null when it is archived already. */
export async function review(host: HostStore, id: string) {
  const info = host.session(id);
  if (info?.time.archived) return null;
  let check = await host.inspectArchive(id);
  // archiveBranch's local recovery: a folder that cannot be inspected is re-inspected local-only,
  // so /exit, /clear and a subagent archive can confirm the revision they archive (native.ts
  // routes the local inspection to buildLocalArchiveQuestion).
  if (check.inspection?.recovery?.available) {
    check = await host.inspectArchive(id, { scope: "local" });
    if (check.inspection?.scope !== "local") throw new Error("Local archive recovery is unavailable.");
  }
  return { id, check, facts: archiveSessionFacts([id], (check.inspection?.sessions ?? []) as InspectedSession[]) };
}

/** The question for one reviewed archive: the local-only warning on a local inspection, else by facts. */
export function reviewQuestion(checked: { check: { inspection?: ArchiveInspectionLike | null }; facts: ArchiveQuestionFacts }): ConfirmDialogInput | null {
  return checked.check.inspection?.scope === "local"
    ? buildLocalArchiveQuestion(checked.check.inspection)
    : buildArchiveQuestion(checked.facts);
}

/** One child: inspect it, ask when work stops or its own subagents go with it, archive it. */
export async function archiveSubagent(host: HostStore, id: string): Promise<void> {
  try {
    const checked = await review(host, id);
    if (!checked) return;
    const question = reviewQuestion(checked);
    if (question && !(await confirmDialog(question))) return;
    await host.archive(id, checked.check);
    showArchiveToast(host, [id]);
  } catch (error) {
    toast.error(composerErrorMessage(error));
  }
}

/** Every finished child (not running, not needing input): one question, then one by one with progress. */
export async function archiveFinishedSubagents(
  host: HostStore,
  ids: readonly string[],
  onStatus: (status: ArchiveFinishedStatus) => void,
): Promise<void> {
  if (!ids.length) return;
  let completedCount = 0;
  let failedCount = 0;
  let totalCount = ids.length;
  onStatus({ kind: "archiving", completedCount, totalCount });
  try {
    const reviews = (await Promise.all(ids.map((id) => review(host, id)))).filter((entry) => entry !== null);
    totalCount = reviews.length;
    if (!totalCount) {
      onStatus({ kind: "idle" });
      return;
    }
    onStatus({ kind: "archiving", completedCount, totalCount });
    const localReview = reviews.find((entry) => entry.check.inspection?.scope === "local");
    const question = localReview
      ? buildLocalArchiveQuestion(localReview.check.inspection as ArchiveInspectionLike)
      : buildArchiveQuestion({
          agents: reviews.length,
          name: reviews[0]?.facts.name ?? null,
          running: reviews.reduce((sum, entry) => sum + entry.facts.running, 0),
          subagents: reviews.reduce((sum, entry) => sum + entry.facts.subagents, 0),
        });
    if (question && !(await confirmDialog(question))) {
      onStatus({ kind: "idle" });
      return;
    }
    const archived: string[] = [];
    for (const entry of reviews) {
      try {
        await host.archive(entry.id, entry.check);
        archived.push(entry.id);
      } catch (error) {
        failedCount++;
        toast.error(composerErrorMessage(error));
      }
      completedCount++;
      onStatus({ kind: "archiving", completedCount, totalCount });
    }
    if (archived.length) showArchiveToast(host, archived);
  } catch (error) {
    failedCount = totalCount;
    toast.error(composerErrorMessage(error));
  }
  onStatus(failedCount ? { kind: "failed", failedCount, totalCount } : { kind: "idle" });
}
