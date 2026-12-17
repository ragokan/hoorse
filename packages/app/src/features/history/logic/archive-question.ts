// The one question an archive asks before it archives anything.
//
// Archiving a session archives its whole descendant tree without asking. A confirmation is kept only
// for what the user would lose by not knowing: running work the archive stops, and the local-only
// warning for a folder that cannot be inspected.
import type { ConfirmDialogInput } from "../../../ui";

export interface InspectedSession {
  session: { id: string; title?: string; metadata?: Record<string, unknown> };
  running?: boolean;
}

/** The question for an inspected tree: null when nothing running would be stopped. */
export function buildArchiveQuestion(sessions: readonly InspectedSession[] | undefined): ConfirmDialogInput | null {
  if (!sessions?.some((session) => session.running)) return null;
  return {
    title: "Archive session?",
    message: "This stops the running work. Archive anyway?",
    confirmLabel: "Archive",
    cancelLabel: "Cancel",
    destructive: true,
  };
}

/** The inspection an archive question is built from (ArchiveCheck["inspection"]). */
export interface ArchiveInspectionLike {
  sessions?: readonly InspectedSession[];
  scope?: string;
  recovery?: { available?: boolean; pendingInputUnknownSessionIDs?: readonly string[] } | null;
}

/**
 * buildLocalArchiveQuestion: the explicit local-only warning a missing-folder
 * archive always asks, folders kept, running local work stopped, unchecked pending input named.
 */
export function buildLocalArchiveQuestion(inspection: ArchiveInspectionLike): ConfirmDialogInput {
  const running = (inspection.sessions ?? []).some((session) => session.running);
  const message = [
    "Only local chats will be archived. Folders will be kept.",
    running ? "Local running work will be stopped." : "",
    inspection.recovery?.pendingInputUnknownSessionIDs?.length
      ? "Pending input in missing folders could not be checked."
      : "",
  ]
    .filter(Boolean)
    .join(" ");
  return {
    title: "Archive local chats only?",
    message,
    confirmLabel: "Archive local chats",
    cancelLabel: "Cancel",
    destructive: true,
  };
}

/** clientArchiveQuestion: a local-scope inspection asks the local question; any other asks only for running work. */
export function inspectionArchiveQuestion(inspection: ArchiveInspectionLike | undefined): ConfirmDialogInput | null {
  if (!inspection) return null;
  if (inspection.scope === "local") return buildLocalArchiveQuestion(inspection);
  return buildArchiveQuestion(inspection.sessions ?? []);
}
