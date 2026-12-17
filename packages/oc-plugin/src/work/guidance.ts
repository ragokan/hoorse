import type { Plugin } from "@opencode/plugin";
import type { Registration } from "@opencode/plugin/promise/registration";
import { Effect } from "effect";
import { diagnosticReason } from "../runtime/problems";

/** The same bytes on every request: a constant, so the prompt cache keeps hitting. */
export const WORK_GUIDANCE = `<work-card>
The user tracks this session in a Work card: "Needs you" first, then the GitHub issues and pull requests the session works on. On a long session they read the card instead of scrolling back, so anything that needs them goes there.

Call needs_user for something that is not a question, when the user has to act or know and you can keep working meanwhile:
- a step only they can take: sign in, provide a secret or a file, approve a spend, a deploy or a deletion, act on their own machine or device
- something you found that changes their plan: a wrong premise, a risk, a blocker ahead
Title it as the request or the finding, readable without the transcript ("Sign in to the staging registry", not "Blocked"). Put the context in detail. Flag each thing once; don't flag it again while it is open.
Never use it for a question: a choice, a decision, a preference, anything the user answers. Ask those with the question tool; a pending question already shows in Needs you. A decision you go ahead on with an assumption is not a need: state the assumption in your reply, and if you need the answer before you can continue, ask with the question tool.
Don't call it for progress, a summary of finished work, an offer at the end of a reply ("Want me to…?"), or anything already waiting on the user as a question or a permission prompt.
In a subagent, ask your parent with the question tool for what it can decide; use needs_user only for what only the user can do.
Call needs_user_done with its id once the user has done it, or once it no longer applies.

Call work_link when this session starts working on a GitHub issue or pull request: one the user names as the task, one you open, or the pull request for a branch you push. Pass parent when a pull request belongs to an issue you linked. Don't link items you only read for reference. Call work_unlink when the session stops working on one.

Pass work_link a watch only when the user asked to follow an item, or when handing a pull request to CI or review and the session will go on. Pick the smallest set that covers what you are waiting for. Stop watching with [] when you are done, and never watch what you aren't acting on.
</work-card>`;

/** The requests that share a session's prompt-cache prefix; see `registerWorkGuidance`. */
const REQUESTS = ["context", "compaction"] as const;

function failed(error: unknown) {
  Effect.runSync(
    Effect.logWarning({ code: "work.guidance_failed", reason: diagnosticReason(error) }),
  );
}

/**
 * Tells agents when to call the Work tools. The tool descriptions stay what each tool does; this
 * says when.
 *
 * Context and compaction requests both carry it, at the same place and in the same bytes: the
 * summary OpenCode precomputes in the background is the main turn's request plus one more
 * message, and it only reads the main turn's prompt cache while the two share their prefix.
 * Without it on compaction, every background summary re-read the whole conversation at the full
 * input price and the session waited on it. Compaction gets the same `tools` and agent as the
 * request it summarizes, so `needs_user` decides here as it does for context, with nothing
 * remembered per session. Generate and title requests are one-off and don't carry it.
 */
export async function registerWorkGuidance(ctx: Plugin.Context) {
  const registrations: Registration[] = [];
  for (const kind of REQUESTS) {
    registrations.push(
      await ctx.session.hook(kind, (event) => {
        try {
          if (!event.tools.needs_user) return;
          event.system.push({ type: "text", text: WORK_GUIDANCE });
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
            if (!event.tools.needs_user) return;
            const instructions = event.options.claudeCodeInstructions;
            event.options.claudeCodeInstructions =
              WORK_GUIDANCE + "\n\n" + (typeof instructions === "string" ? instructions : "");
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
