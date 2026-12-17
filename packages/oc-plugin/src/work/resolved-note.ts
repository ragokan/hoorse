// The note a session gets when the user resolves one of its Attention items, from the app or the TUI
// (`annotations.apply` needs.resolve). It goes the way a watch's message does: one synthetic input,
// queued behind a running turn, waking an idle session, an automatic input that never renews Claude's
// auto-resume budget. An item the agent resolves itself (`needs_user_done`) sends nothing.
import type { SessionInfo, SessionSyntheticInput } from "@opencode/client";
import { createHash } from "node:crypto";
import { Effect } from "effect";
import { automaticInput } from "../runtime/input-provenance";
import { diagnosticReason } from "../runtime/problems";
import { WORK_LIMITS, type WorkNeed } from "./shared";

const NOTICE =
  "This is an automatic note from the Work card, not a message from the user. It approves nothing.";

/** Control characters, line and paragraph separators, and the invisible marks that reorder or hide text. */
const INVISIBLE =
  /[\p{Cc}\u2028\u2029\u200B\u200C\u200E\u200F\u202A-\u202E\u2060-\u2064\u2066-\u2069\uFEFF]/gu;

/** The note's text: the title kept to one line of at most WORK_LIMITS.title characters, then the notice. */
export function resolvedNoteText(title: string): string {
  const line = Array.from(title.replace(INVISIBLE, " ").replace(/\s+/g, " ").trim())
    .slice(0, WORK_LIMITS.title)
    .join("")
    .trim();
  return `The user resolved: ${line}\n${NOTICE}`;
}

/** One id per item, so a repeat is the same message and never a second one. */
function noteID(sessionID: string, needID: string): string {
  const hash = createHash("sha256").update(`needs-resolved/${sessionID}/${needID}`);
  return `msg_${hash.digest("hex").slice(0, 26)}`;
}

/** What the note needs of the own-service client; the real one satisfies it. */
export interface ResolvedNoteClient {
  session: {
    synthetic(input: SessionSyntheticInput, options?: { signal?: AbortSignal }): Promise<unknown>;
  };
}

/**
 * Tells a root session the user resolved `needs`, one note each. A subagent has no card and an archived
 * session is not woken. A staged rewind holds the note natively and it is not woken (as a watch's isn't).
 * The record is already written when this runs, so a note that fails is logged and never thrown.
 */
export async function noteUserResolved(
  client: ResolvedNoteClient,
  session: Pick<SessionInfo, "id" | "parentID" | "revert"> & {
    time: Pick<SessionInfo["time"], "archived">;
  },
  needs: readonly WorkNeed[],
  signal?: AbortSignal,
): Promise<void> {
  if (session.parentID !== undefined || session.time.archived !== undefined) return;
  for (const need of needs) {
    try {
      await client.session.synthetic(
        {
          sessionID: session.id,
          id: noteID(session.id, need.id),
          text: resolvedNoteText(need.title),
          description: "Attention resolved",
          // The input marker keeps this out of "new human work" (budgets, peer authorization).
          metadata: {
            ...automaticInput("needs-resolved"),
            source: "work-card",
            sessionID: session.id,
            needID: need.id,
          },
          delivery: "queue",
          resume: session.revert === undefined,
        },
        { signal },
      );
    } catch (error) {
      signal?.throwIfAborted();
      Effect.runSync(
        Effect.logWarning({ code: "work.resolved_note_failed", reason: diagnosticReason(error) }),
      );
    }
  }
}
