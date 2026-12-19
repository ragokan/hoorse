import type { Context } from "@opencode/plugin/promise/plugin";
import type { SessionContext } from "@opencode/plugin/promise/session";
import { createCleanup } from "../runtime/cleanup.js";

const CHILD_QUESTION = [
  "Ask your delegation parent a question when you need a decision to continue.",
  "The parent receives the form ID, question and options as a deduplicated notice and can answer with subagent_send or escalate to the user.",
  "Your execution keeps waiting on the native form; the parent's answer resumes it. Do not finish or poll while waiting.",
  "Human-only forms and permissions still require the human; this tool does not grant approval authority.",
  "Provide concise questions and options. Use multiple: true only when more than one option may be selected; free-form answers remain available.",
].join("\n");

/** Keep the native form/executor and top-level description; change only the child's audience. */
export async function registerChildQuestions(ctx: Context) {
  const cleanup = createCleanup();
  const describe = async (event: SessionContext) => {
    const question = event.tools.question;
    if (!question) return;
    const session = await ctx.session.get({ sessionID: event.sessionID });
    if (session.parentID === undefined) return;
    question.description = CHILD_QUESTION;
  };
  try {
    for (const hook of ["context", "compaction", "generate"] as const) {
      const registration = await ctx.session.hook(hook, describe);
      cleanup.add(() => registration.dispose());
    }
    return () => cleanup.close();
  } catch (error) {
    await cleanup.close();
    throw error;
  }
}
