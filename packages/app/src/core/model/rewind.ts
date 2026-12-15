// Rewinding (reverting) a session.
import type { SessionStatus } from "../types";
import type { StreamItem } from "./chat-types";

/** A commit that failed after its stage (rewind.ts); the stage is left for the next rewind. */
export const REWIND_INCOMPLETE = "Rewind didn't finish. Choose the message again to complete it.";

/** The command center's refusal when the latest turn moved during the confirmation. */
export const LATEST_TURN_CHANGED = "The latest turn changed. Open Command Center to select it again.";

/**
 * `session.revert.commit` failed after `session.revert.stage` succeeded. Native OpenCode has no
 * atomic rewind: the app never clears or rolls back a possibly foreign stage, it asks the user to
 * choose the message again. `cause` is the commit's error.
 */
export class RewindIncompleteError extends Error {
  readonly cause: unknown;
  constructor(cause: unknown) {
    super(REWIND_INCOMPLETE);
    this.name = "RewindIncompleteError";
    this.cause = cause;
  }
}

/** The command center's confirmation for "Rewind latest turn" (rewind-registration.tsx). */
export function rewindConfirmation(files: boolean) {
  return {
    title: files ? "Rewind latest turn and files?" : "Rewind latest turn?",
    message: "This action cannot be undone.",
    confirmLabel: "Rewind",
    destructive: true,
  } as const;
}

/**
 * The message "Rewind latest turn" targets: the newest user message in the live head, else in
 * the settled history; none when it is a sub-agent's message, an automation's or blank.
 */
export function latestRewindTarget(history: readonly StreamItem[], head: readonly StreamItem[]): string | undefined {
  const latest =
    head.findLast((item) => item.kind === "user_message") ?? history.findLast((item) => item.kind === "user_message");
  return latest?.kind === "user_message" && !latest.agentEvent && !latest.automationLabel && latest.text.trim()
    ? latest.messageId
    : undefined;
}

/** Whether the command center offers "Rewind latest turn" (screen.tsx): framed, not syncing, nothing staged. */
export function canOfferLatestRewind(framed: boolean | undefined, syncing: boolean, staged: boolean): boolean {
  return framed === true && !syncing && !staged;
}

/** The rewound prompt goes back to an empty composer only (rewind.ts). */
export function restoreComposerTextIfEmpty(input: { currentText: string; rewoundText: string }): string {
  if (input.currentText.length > 0) return input.currentText;
  return input.rewoundText;
}

/** A turn runs (busy or waiting to retry); the app offers no rewind then (screen.tsx). */
export function sessionIsRunning(status: SessionStatus | undefined): boolean {
  return status?.type === "busy" || status?.type === "retry";
}
