import type { Plugin } from "@opencode/plugin";
import type { Registration } from "@opencode/plugin/promise/registration";
import { Effect } from "effect";
import { diagnosticReason } from "../runtime/problems";

/** The same bytes on every request: a constant, so the prompt cache keeps hitting. */
export const WORK_GUIDANCE = `<work-card>
The user tracks this session in a Work card: "Needs You" first, then the GitHub issues and pull requests the session works on. On a long session they read the card instead of scrolling back, so anything that needs them goes there.

Call needs_user for something that is not a question, when the user has to act or know and you can keep working meanwhile:
- a step only they can take: sign in, provide a secret or a file, act on their own machine or device or in an outside service
- something you found that changes their plan: a wrong premise, a risk, a blocker ahead
Title it as the request or the finding, readable without the transcript ("Sign in to the staging registry", not "Blocked"). Put the context in detail. Flag each thing once; don't flag it again while it is open.
Never use it for a question: a choice, a decision, an approval, a preference, anything the user answers. Ask those with the question tool; a pending question already shows in Needs You. A decision you go ahead on with an assumption is not a need: state the assumption in your reply, and if you need the answer before you can continue, ask with the question tool.
Don't call it for progress, a summary of finished work, an offer at the end of a reply ("Want me to…?"), or anything already waiting on the user as a question or a permission prompt.
Call needs_user_done with its id once the user has done it, or once it no longer applies.

Call edit_work_items to put the GitHub issues and pull requests this session works on in the card: every pull request you open or push to and every issue you work on, including one the user names as the task. Your subagents can't edit the card, so add the pull requests they open or push to. Add them as the work starts, several in one call, and give a pull request its issue as parent. Don't add items you only read for reference. Remove one when the session stops working on it.

The card shows them, so your replies don't: never list pull request or issue URLs, or a list of them, in a reply. Name one by its number only where the prose needs it.

Set a watch on an item only when the user asked to follow it, or when handing a pull request to CI or review and the session will go on. Pick the smallest set that covers what you are waiting for. Stop watching with [] when you are done, and never watch what you aren't acting on.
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
  return () => {
    for (const registration of registrations) registration.dispose();
  };
}
