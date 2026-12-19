import type { Plugin } from "@opencode/plugin";
import type { Registration } from "@opencode/plugin/promise/registration";
import { Effect } from "effect";
import { diagnosticReason } from "../runtime/problems";

/** The same bytes on every request: a constant, so the prompt cache keeps hitting. */
export const WORK_GUIDANCE = `<work-card>
The user tracks this session in a Work card.
needs_user: only for something the user must read or do (a sign-in, a secret, a manual step, a finding that changes their plan); it notifies no one. Never for a question (use the question tool), progress or a summary. Title it to read without the transcript, flag each thing once, call needs_user_done when it no longer applies; the user may also resolve or answer it, and you'll be told.
edit_work_items: as the work starts, link every pull request you open, push to or review and every issue you work on, in one call, each pull request under its issue. Subagents can't edit the card, so link their pull requests. Skip items you only read.
The card shows them: never list pull request or issue URLs in a reply; name one by number only where the prose needs it.
Watch an item only when the user asked, or when you hand a pull request to CI or review and will go on: the smallest set, stopped with [].
</work-card>`;

/** The task list's one line, for every agent with the todo tool, subagents included. */
export const TODO_GUIDANCE =
  "Tasks (todowrite): Keep task items short and plain. Update regularly.";

/**
 * The blocks a request's tools call for, always in this order: the same tools give the same bytes,
 * so the prompt cache keeps hitting. The Work block follows `needs_user`, which only a root session
 * keeps (see `registerWorkRootOnly`); the task line follows `todowrite`, in any session that has it.
 */
function guidanceFor(tools: Record<string, unknown>): string[] {
  return [
    ...(tools.needs_user ? [WORK_GUIDANCE] : []),
    ...(tools.todowrite ? [TODO_GUIDANCE] : []),
  ];
}

/** The requests that share a session's prompt-cache prefix; see `registerWorkGuidance`. */
const REQUESTS = ["context", "compaction"] as const;

function failed(error: unknown) {
  Effect.runSync(
    Effect.logWarning({ code: "work.guidance_failed", reason: diagnosticReason(error) }),
  );
}

/**
 * Tells agents when to call the Work tools, and how to keep their task list. The tool descriptions
 * stay what each tool does; this says when.
 *
 * Context and compaction requests both carry it, at the same place and in the same bytes: the
 * summary OpenCode precomputes in the background is the main turn's request plus one more
 * message, and it only reads the main turn's prompt cache while the two share their prefix.
 * Without it on compaction, every background summary re-read the whole conversation at the full
 * input price and the session waited on it. Compaction gets the same `tools` and agent as the
 * request it summarizes, so `needs_user` and `todowrite` decide here as they do for context, with
 * nothing remembered per session. Generate and title requests are one-off and don't carry it.
 */
export async function registerWorkGuidance(ctx: Plugin.Context) {
  const registrations: Registration[] = [];
  for (const kind of REQUESTS) {
    registrations.push(
      await ctx.session.hook(kind, (event) => {
        try {
          for (const text of guidanceFor(event.tools)) event.system.push({ type: "text", text });
        } catch (error) {
          failed(error);
        }
      }),
      // claude-agent sends `claudeCodeInstructions`, built from `system` before plugin hooks run,
      // so `system` never reaches it. Prepend: the cc-proxy routing marker must stay last.
      await ctx.session.hook(
        kind,
        (event) => {
          try {
            const blocks = guidanceFor(event.tools);
            if (blocks.length === 0) return;
            const instructions = event.options.claudeCodeInstructions;
            event.options.claudeCodeInstructions =
              blocks.join("\n\n") + "\n\n" + (typeof instructions === "string" ? instructions : "");
          } catch (error) {
            failed(error);
          }
        },
        { providerID: "claude-agent" },
      ),
    );
  }
  return async () => {
    await Promise.all(registrations.map((registration) => registration.dispose()));
  };
}
